#!/usr/bin/env node
/**
 * sanitize-export — deterministic anonymizer for Avi (NSX ALB) controller
 * configuration exports. Turns a real export into a committable test fixture
 * ("golden corpus") that keeps the exact object/reference graph shape but
 * leaks nothing identifying.
 *
 *   node tools/sanitize-export.mjs <in.json> <out.json> [--key <secret>]
 *
 * Mapping is HMAC-SHA256 keyed by --key (default: 32 random bytes per run, so
 * the mapping cannot be dictionary-reversed). Within one run a given original
 * string always maps to the same output, so a pool's `name` and every
 * `?name=` / `#name` in refs pointing at it stay equal and the graph resolves
 * identically. Every table is collision-checked, so the mapping is injective.
 *
 * Zero dependencies (node: built-ins only). Unlike the app, this tool parses
 * the whole file at once — it is an offline fixture generator, not a viewer.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const REDACTED = 'REDACTED';
export const REDACTED_BLOB = 'REDACTED-BLOB';
export const CONTROLLER_ORIGIN = 'https://controller.example';

const ENUM_LIKE = /^[A-Z][A-Z0-9_]*$/;
const BUILTIN_NAMES = new Set(['Default-Cloud', 'Default-Group', 'global', 'management', 'admin', '*']);
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SECRET_KEY_1 = /(^|_)(password|passphrase|passwd|secret|private_key|privkey|salt|token|community)($|_)/i;
const SECRET_KEY_2 = /(^|_)(private|aes|hmac|secret|api|access|ssh|session|enc|encryption|signing|psk)_key$/i;
const BASE64ISH = /^[A-Za-z0-9+/=\s]+$/;
const ORIGIN_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*$/i;
const API_WORD = /^[a-z][a-z0-9_]*$/;
const ID_PREFIX = /^([a-z][a-z0-9_]*)-(.+)$/;
// vCenter managed-object ids (dvportgroup-12, domain-c9, host-17) appear both
// standalone and inside Avi ids (dvportgroup-12-cloud-<uuid>); map them the
// same way in both places, keeping the type word and the numeric shape.
const MOREF_TYPES = 'datacenter|domain|host|dvportgroup|dvs|network|vm|resgroup|group|datastore|folder|cluster|vapp';
const MOREF_WHOLE = new RegExp(`^(${MOREF_TYPES})-([a-z]?)(\\d+)$`);
const MOREF_ANY = new RegExp(`(?<![A-Za-z0-9])(${MOREF_TYPES})-([a-z]?)(\\d+)(?![A-Za-z0-9])`, 'g');
// Non-identifying addresses kept verbatim (wildcards, loopback, netmasks).
const KEEP_IPS = new Set(['0.0.0.0', '127.0.0.1', '255.255.255.255', '::', '::1']);

const META_VERBATIM = new Set(['version', 'order', 'url_encode', 'use_tenant', 'upgrade_mode', 'encrypted_sensitive_fields']);
const META_REDACT = new Set(['cert_data', 'salt', 'test_string']);

export function isRefKey(key) {
  return key === 'ref' || key.endsWith('_ref') || key.endsWith('_refs');
}
export function isSecretKey(key) {
  return key === 'key' || SECRET_KEY_1.test(key) || SECRET_KEY_2.test(key);
}
function isIdKey(key) {
  return key === 'uuid' || key === 'uuids' || key.endsWith('_uuid') || key.endsWith('_uuids');
}
function isBlob(s) {
  return s.includes('-----BEGIN') || (s.length > 200 && BASE64ISH.test(s));
}
function isNetmask(s) {
  if (!isIPv4(s)) return false;
  const n = s.split('.').reduce((acc, o) => acc * 256 + Number(o), 0);
  const inv = (2 ** 32 - 1 - n);
  return (inv & (inv + 1)) === 0 && s.startsWith('255.'); // contiguous ones, e.g. 255.255.255.0
}
function isPreservedLiteral(s) {
  return ENUM_LIKE.test(s) || BUILTIN_NAMES.has(s) || s.startsWith('System-');
}
function decode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function newStats() {
  return {
    preserved: { empty: 0, enum: 0, builtin: 0, meta: 0, ip: 0, structural: 0 },
    mapped: { name: 0, uuid: 0, id: 0, ref: 0, ipv4: 0, ipv6: 0 },
    redacted: { secret: 0, blob: 0, meta: 0 },
    unique: { names: 0, uuids: 0, ipv4: 0, ipv6: 0, morefs: 0 },
  };
}

/**
 * Sanitize a parsed export object. Pure: returns a new object, never mutates
 * the input. Same {obj, key} -> byte-identical output.
 * @returns {{ out: object, stats: object }}
 */
export function sanitizeExport(obj, { key } = {}) {
  const secret = key == null ? randomBytes(32) : Buffer.from(String(key), 'utf8');
  const stats = newStats();
  const hmac = (s) => createHmac('sha256', secret).update(s, 'utf8').digest();

  // One table per category; `taken` spans all of them so outputs never collide.
  const taken = new Set();
  const tables = { names: new Map(), uuids: new Map(), ipv4: new Map(), ipv6: new Map(), morefs: new Map() };
  function injective(table, input, make) {
    let out = table.get(input);
    if (out !== undefined) return out;
    for (let i = 0; ; i++) {
      out = make(hmac(i === 0 ? input : input + '\u0000' + i));
      if (!taken.has(out)) break;
    }
    taken.add(out);
    table.set(input, out);
    return out;
  }
  const mapName = (s) => injective(tables.names, s, (h) => 'n-' + h.toString('hex').slice(0, 10));
  const mapUuid = (u) => injective(tables.uuids, u.toLowerCase(), (h) => {
    h[6] = (h[6] & 0x0f) | 0x40; // RFC 4122 v4 shape, for realism
    h[8] = (h[8] & 0x3f) | 0x80;
    const x = h.toString('hex');
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
  });
  const mapV4 = (ip) => injective(tables.ipv4, ip, (h) => `10.${h[0]}.${h[1]}.${1 + (h[2] % 254)}`);
  const mapV6 = (ip) => injective(tables.ipv6, ip, (h) => 'fd00::' +
    [0, 2, 4, 6].map((i) => h.readUInt16BE(i).toString(16)).join(':'));
  const mapMoref = (s) => injective(tables.morefs, s, (h) => {
    const [, type, letter] = s.match(MOREF_WHOLE);
    return `${type}-${letter}${1 + (h.readUInt32BE(0) % 999999)}`;
  });
  /** Map uuids and vCenter morefs inside a structural id, keeping the text between them. */
  const mapEmbedded = (s) => s.split(new RegExp(`(${UUID_RE.source})`, 'i')).map((piece, i) =>
    i % 2 === 1 ? mapUuid(piece) : piece.replace(MOREF_ANY, (m) => mapMoref(m))).join('');

  /**
   * Core scalar mapping, shared by name fields and the name/tenant/cloud/#
   * parts of refs so both sides of every reference map identically.
   * Returns [output, category].
   */
  function mapScalar(s) {
    if (s.trim() === '') return [s, 'preserved.empty'];
    if (ENUM_LIKE.test(s)) return [s, 'preserved.enum'];
    if (BUILTIN_NAMES.has(s) || s.startsWith('System-')) return [s, 'preserved.builtin'];
    if (KEEP_IPS.has(s) || isNetmask(s)) return [s, 'preserved.ip'];
    if (isIPv4(s)) return [mapV4(s), 'mapped.ipv4'];
    if (isIPv6(s)) return [mapV6(s), 'mapped.ipv6'];
    const cidr = s.match(/^([^/]+)\/(\d{1,3})$/);
    if (cidr && isIPv4(cidr[1])) return [mapScalar(cidr[1])[0] + '/' + cidr[2], 'mapped.ipv4'];
    if (cidr && isIPv6(cidr[1])) return [mapScalar(cidr[1])[0] + '/' + cidr[2], 'mapped.ipv6'];
    UUID_RE.lastIndex = 0;
    if (UUID_RE.test(s)) {
      // Keep structural text around embedded uuids (pool-<uuid>,
      // dvportgroup-12-cloud-<uuid>) but not free text that merely contains one.
      const residue = s.replace(UUID_RE, '');
      if (!/\s/.test(residue) && residue.length <= 64) return [mapEmbedded(s), 'mapped.uuid'];
    }
    if (MOREF_WHOLE.test(s)) return [mapMoref(s), 'mapped.id'];
    return [mapName(s), 'mapped.name'];
  }

  /** uuid fields and ref path segments: like mapScalar, but keeps a type-token prefix (user-1 -> user-n-…). */
  function mapId(s) {
    UUID_RE.lastIndex = 0;
    if (s.trim() === '' || isPreservedLiteral(s) || UUID_RE.test(s) || MOREF_WHOLE.test(s)) return mapScalar(s);
    const m = s.match(ID_PREFIX);
    if (m) {
      const [rest, cat] = mapScalar(m[2]);
      return [m[1] + '-' + rest, cat.startsWith('preserved') ? 'preserved.structural' : 'mapped.id'];
    }
    return mapScalar(s);
  }

  /** Re-encode a mapped URL component only when it changed. */
  function urlPart(raw, fn) {
    const dec = decode(raw);
    const [mapped] = fn(dec);
    return mapped === dec ? raw : encodeURIComponent(mapped);
  }

  function mapQuery(qs) {
    return qs.split('&').map((pair) => {
      const eq = pair.indexOf('=');
      if (eq === -1) return pair;
      const k = pair.slice(0, eq);
      if (k !== 'name' && k !== 'tenant' && k !== 'cloud') return pair;
      return k + '=' + urlPart(pair.slice(eq + 1), mapScalar);
    }).join('&');
  }

  /** Split "<base>?<query>#<frag>" the way the app's parseRef does. */
  function splitUrl(s) {
    const hash = s.indexOf('#');
    const beforeHash = hash === -1 ? s : s.slice(0, hash);
    const q = beforeHash.indexOf('?');
    return {
      base: q === -1 ? beforeHash : beforeHash.slice(0, q),
      query: q === -1 ? null : beforeHash.slice(q + 1),
      frag: hash === -1 ? null : s.slice(hash + 1),
    };
  }
  function joinUrl(base, query, frag) {
    return base + (query === null ? '' : '?' + mapQuery(query)) + (frag === null ? '' : '#' + urlPart(frag, mapScalar));
  }

  /** Rewrite a ref-like string in place, preserving its exact form. Returns [out, category]. */
  function mapRef(s, refKeyed) {
    const at = s.indexOf('/api/');
    if (at === -1) {
      if (!refKeyed) return mapScalar(s);
      const { base, query, frag } = splitUrl(s);
      if (query === null && frag === null) return mapScalar(s); // bare name ref
      const out = joinUrl(base === '' ? '' : mapScalar(base)[0], query, frag);
      return [out, out === s ? 'preserved.structural' : 'mapped.ref'];
    }
    const prefix = s.slice(0, at);
    if (prefix !== '' && !ORIGIN_RE.test(prefix)) return mapScalar(s); // free text mentioning /api/
    const { base, query, frag } = splitUrl(s.slice(at + 5));
    if (/\s/.test(base)) return mapScalar(s);
    const segs = base.split('/').map((seg, i) => {
      if (seg === '') return seg;
      if (i === 0) return API_WORD.test(seg.toLowerCase()) ? seg : urlPart(seg, mapScalar); // object type
      if (i === 1) return urlPart(seg, mapId); // uuid / id
      return API_WORD.test(seg) ? seg : urlPart(seg, mapScalar); // sub-resource (runtime, detail, …)
    });
    const out = (prefix === '' ? '' : CONTROLLER_ORIGIN) + '/api/' + joinUrl(segs.join('/'), query, frag);
    return [out, out === s ? 'preserved.structural' : 'mapped.ref'];
  }

  function count(cat) {
    const [group, name] = cat.split('.');
    stats[group][name]++;
  }

  /** Decide one string value given its key context. */
  function mapString(s, key, ctx) {
    let res;
    if (s.trim() === '') res = [s, 'preserved.empty'];
    else if (ctx.secret && !isRefKey(key)) res = [REDACTED, 'redacted.secret'];
    else if (isBlob(s)) res = [REDACTED_BLOB, 'redacted.blob'];
    else if (isIdKey(key)) res = mapId(s);
    else if (isRefKey(key) || s.includes('/api/')) res = mapRef(s, isRefKey(key));
    else res = mapScalar(s);
    count(res[1]);
    return res[0];
  }

  function walk(v, key, ctx) {
    if (typeof v === 'string') return mapString(v, key, ctx);
    if (v === null || typeof v !== 'object') return v; // numbers, booleans, null
    if (Array.isArray(v)) return v.map((x) => walk(x, key, ctx));
    const out = {};
    // ASSUMPTION: script/param bags flag secrets with is_sensitive: true on a {name, value} pair.
    const sensitiveBag = v.is_sensitive === true;
    for (const k of Object.keys(v)) {
      const secret = ctx.secret || isSecretKey(k) || (sensitiveBag && k === 'value');
      out[k] = walk(v[k], k, secret === ctx.secret ? ctx : { secret });
    }
    return out;
  }

  function verbatim(v) {
    if (typeof v === 'string') { count('preserved.meta'); return v; }
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(verbatim);
    const out = {};
    for (const k of Object.keys(v)) out[k] = verbatim(v[k]);
    return out;
  }

  function walkMeta(meta) {
    const out = {};
    for (const k of Object.keys(meta)) {
      const v = meta[k];
      if (META_VERBATIM.has(k)) out[k] = verbatim(v);
      else if (META_REDACT.has(k)) { out[k] = REDACTED; count('redacted.meta'); }
      else if (k === 'cluster_uuid' && typeof v === 'string') { const [o, c] = mapId(v); out[k] = o; count(c); }
      else out[k] = walk(v, k, { secret: isSecretKey(k) });
    }
    return out;
  }

  const ROOT = { secret: false };
  let out;
  if (obj !== null && typeof obj === 'object' && !Array.isArray(obj)) {
    out = {};
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      out[k] = k === 'META' && v !== null && typeof v === 'object' && !Array.isArray(v) ? walkMeta(v) : walk(v, k, ROOT);
    }
  } else {
    out = walk(obj, '', ROOT);
  }
  stats.unique = { names: tables.names.size, uuids: tables.uuids.size, ipv4: tables.ipv4.size, ipv6: tables.ipv6.size, morefs: tables.morefs.size };
  return { out, stats };
}

// ----------------------------------------------------------------------
// CLI
// ----------------------------------------------------------------------

function usage(msg) {
  if (msg) process.stderr.write('error: ' + msg + '\n');
  process.stderr.write('usage: node tools/sanitize-export.mjs <in.json> <out.json> [--key <secret>]\n');
  process.exit(2);
}

function main(argv) {
  const pos = [];
  let key;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--key') { key = argv[++i]; if (key === undefined) usage('--key needs a value'); }
    else if (argv[i] === '-h' || argv[i] === '--help') usage();
    else pos.push(argv[i]);
  }
  if (pos.length !== 2) usage('expected <in.json> <out.json>');
  const [inPath, outPath] = pos;
  let obj;
  try {
    obj = JSON.parse(readFileSync(inPath, 'utf8'));
  } catch (e) {
    usage(`cannot read ${inPath}: ${e.message}`);
  }
  // Match the controller's own export layout (tab-indented).
  const { out, stats } = sanitizeExport(obj, { key });
  const text = JSON.stringify(out, null, '\t') + '\n';
  writeFileSync(outPath, text);
  process.stdout.write(`wrote ${outPath} (${Buffer.byteLength(text)} bytes; key: ${key == null ? 'random per run' : 'from --key'})\n`);
  process.stdout.write(JSON.stringify(stats, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
