import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { sanitizeExport, REDACTED, REDACTED_BLOB } from '../sanitize-export.mjs';
import { app } from '../extract-app.mjs';

const KEY = 'unit-test-key';
const h = (s) => 'n-' + createHmac('sha256', KEY).update(s, 'utf8').digest('hex').slice(0, 10);
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_G = new RegExp(UUID, 'gi');

const U = {
  cloud: '11111111-2222-3333-4444-555555555555',
  pool: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  vs: '0f0f0f0f-1e1e-2d2d-3c3c-4b4b4b4b4b4b',
  cluster: '99999999-8888-7777-6666-555555555555',
};
const PEM = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----\n';
const B64 = 'QUJD'.repeat(60); // 240 chars of base64

/** Small export exercising every rule; shapes mirror a real 30.2.x export. */
function fixture() {
  return {
    Tenant: [{ name: 'admin', uuid: 'admin', url: '/api/tenant/admin', description: '' }],
    Cloud: [
      { name: 'Default-Cloud', uuid: 'cloud-' + '22222222-2222-2222-2222-222222222222', tenant_ref: '/api/tenant/?name=admin' },
      { name: 'vCenterCloud', uuid: 'cloud-' + U.cloud, tenant_ref: '/api/tenant/?name=admin', url: '/api/cloud/cloud-' + U.cloud,
        vtype: 'CLOUD_VCENTER', vcenter_configuration: { username: 'svc-avi@corp.local', password: 'hunter2hunter2', vcenter_url: 'vc01.corp.local' } },
    ],
    VrfContext: [
      { name: 'global', uuid: 'vrfcontext-' + '33333333-3333-3333-3333-333333333333', cloud_ref: '/api/cloud/?tenant=admin&name=Default-Cloud' },
      { name: 'global', uuid: 'vrfcontext-' + '44444444-4444-4444-4444-444444444444', cloud_ref: '/api/cloud/?tenant=admin&name=vCenterCloud' },
      { name: 'management', uuid: 'vrfcontext-' + '55555555-5555-5555-5555-555555555555', cloud_ref: '/api/cloud/?tenant=admin&name=vCenterCloud' },
    ],
    Network: [{
      name: 'PG-Prod-Web', uuid: 'dvportgroup-12-cloud-' + U.cloud, cloud_ref: '/api/cloud/?tenant=admin&name=vCenterCloud',
      configured_subnets: [{ prefix: { ip_addr: { addr: '192.168.10.0', type: 'V4' }, mask: 24 } }],
      labels: [{ key: 'owner', value: 'team-payments' }], netmask: '255.255.255.0', cidr: '172.16.0.0/16',
      vcenter_moref: 'dvportgroup-12', host_moref: 'host-17',
    }],
    NetworkRuntime: [{ name: 'PG-Prod-Web', uuid: 'dvportgroup-12-cloud-' + U.cloud, tenant_ref: '/api/tenant/?name=admin' }],
    HealthMonitor: [{ name: 'System-HTTP', uuid: 'healthmonitor-' + '66666666-6666-6666-6666-666666666666', type: 'HEALTH_MONITOR_HTTP' }],
    Pool: [{
      name: 'VSfortest-pool', uuid: 'pool-' + U.pool, tenant_ref: '/api/tenant/?name=admin',
      cloud_ref: '/api/cloud/?tenant=admin&name=vCenterCloud', lb_algorithm: 'LB_ALGORITHM_LEAST_CONNECTIONS',
      health_monitor_refs: ['/api/healthmonitor/?tenant=admin&name=System-HTTP'],
      servers: [{ ip: { addr: '192.168.10.5', type: 'V4' }, port: 8443, enabled: true, hostname: 'web01.corp.local' },
        { ip: { addr: '2001:db8::5', type: 'V6' }, ratio: null }],
      default_server_port: 80, description: 'owned by alice',
    }],
    VsVip: [{ name: 'v ip', uuid: 'vsvip-1', tenant_ref: '/api/tenant/?name=admin', vip: [{ ip_address: { addr: '192.168.10.5', type: 'V4' } }] }],
    VirtualService: [{
      name: 'web vs/prod', uuid: 'virtualservice-' + U.vs, url: '/api/virtualservice/virtualservice-' + U.vs,
      tenant_ref: '/api/tenant/?name=admin',
      pool_ref: '/api/pool/?tenant=admin&name=VSfortest-pool&cloud=vCenterCloud',
      pool_group_ref: 'https://10.20.30.40/api/pool/pool-' + U.pool + '#VSfortest-pool',
      vsvip_ref: '/api/vsvip/vsvip-1?name=v%20ip&tenant=admin',
      se_group_ref: '/api/serviceenginegroup/?name=Default-Group&include_name=true',
      http_policies: [{ http_policy_set_ref: '/api/httppolicyset/?tenant=admin&name=ghost-policy', index: 11 }],
      vrf_context_ref: '/api/vrfcontext/vrfcontext-' + '44444444-4444-4444-4444-444444444444',
      services: [{ port: 443, enable_ssl: true }], fqdn: '*',
    }],
    DebugVirtualService: [{ name: 'web vs/prod', uuid: 'virtualservice-' + U.vs, tenant_ref: '/api/tenant/?name=admin' }],
    User: [{
      name: 'alice', uuid: 'user-1', username: 'alice', email: 'alice@corp.example',
      password: '$AES2$deadbeef', unix_crypt_password: '$6$salt$hash', backup_passphrase: 'pp-secret',
      access: [{ role_ref: '/api/role/?tenant=admin&name=System-Admin', tenant_ref: '/api/tenant/?name=admin' }],
    }],
    SSLKeyAndCertificate: [{
      name: 'corp-cert', uuid: 'sslkeyandcertificate-' + '77777777-7777-7777-7777-777777777777',
      key: PEM, certificate: { certificate: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n', subject: { common_name: 'www.corp.example' } },
      key_params: { algorithm: 'SSL_KEY_ALGORITHM_RSA' },
    }],
    SystemConfiguration: [{
      uuid: 'default', name: 'default', ssh_key: 'ssh-rsa AAAA', hmac_key: 'k1', api_key: 'k2', aes_key: 'k3',
      snmp_configuration: { community: 'public-ish', sys_contact: 'noc@corp.example' }, token_refresh_interval: 5,
      blob: B64, dns_nameservers: [{ addr: '8.8.4.4', type: 'V4' }], ntp_servers: [{ server: { addr: '0.0.0.0' } }],
    }],
    CertificateManagementProfile: [{
      name: 'le-profile', uuid: 'certificatemanagementprofile-' + '88888888-8888-8888-8888-888888888888',
      script_params: [{ name: 'user', value: 'acme-admin', is_sensitive: false }, { name: 'password', value: 'acme-pw', is_sensitive: true }],
    }],
    META: {
      cert_data: 'Q0VSVA==', cluster_uuid: 'cluster-' + U.cluster, salt: 'c2FsdA==', test_string: 'dGVzdA==',
      encrypted_sensitive_fields: true, order: ['Tenant', 'Cloud', 'Pool'], upgrade_mode: true, url_encode: true, use_tenant: 'admin',
      version: { Date: '2025-09-19T10:32:27', Product: 'controller', ProductName: 'VMware NSX Advanced Load Balancer', Tag: '30.2.5-9056-20250919.103227', Version: '30.2.5', build: 9056, min_version: 15.2 },
    },
  };
}

// ----------------------------------------------------------------------
// Leak + shape helpers (independent of the sanitizer's internals)
// ----------------------------------------------------------------------

/** Split a ref-ish string into comparable components (origin, path segments, query values, fragment). */
function refParts(s) {
  const at = s.indexOf('/api/');
  const hash = s.indexOf('#');
  const before = hash === -1 ? s : s.slice(0, hash);
  const q = before.indexOf('?');
  const base = q === -1 ? before : before.slice(0, q);
  const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
  return [
    at > 0 ? base.slice(0, at) : '',
    ...(at === -1 ? [base] : base.slice(at + 5).split('/')).map(dec),
    ...(q === -1 ? [] : before.slice(q + 1).split('&').map((p) => dec(p.slice(p.indexOf('=') + 1)))),
    hash === -1 ? '' : dec(s.slice(hash + 1)),
  ];
}

/**
 * Walk original and sanitized in parallel. Returns the originals that were
 * changed (mapped or redacted) — whole strings, changed ref components, and
 * embedded uuids — plus the "vocabulary" that legitimately survives verbatim
 * (object keys, preserved strings, non-string literals).
 */
function diffStrings(orig, out) {
  const changed = new Set();
  const vocab = new Set(['true', 'false', 'null', REDACTED, REDACTED_BLOB, 'https://controller.example']);
  (function walk(a, b) {
    if (typeof a === 'string') {
      if (a === b) { vocab.add(a); return; }
      changed.add(a);
      for (const u of a.match(UUID_G) ?? []) changed.add(u);
      if (typeof b === 'string' && (a.includes('/api/') || a.includes('?') || a.includes('#'))) {
        const pa = refParts(a), pb = refParts(b);
        pa.forEach((p, i) => (p === pb[i] ? vocab.add(p) : changed.add(p)));
      }
      return;
    }
    if (a === null || typeof a !== 'object') { vocab.add(String(a)); return; }
    for (const k of Object.keys(a)) { vocab.add(k); walk(a[k], b?.[k]); }
  })(orig, out);
  return { changed, vocab: [...vocab].join('\n') };
}

/** Assert no changed original (len >= 4) survives anywhere in the sanitized text. */
function assertNoLeaks(orig, out, origText, t) {
  const { changed, vocab } = diffStrings(orig, out);
  // Hash-generated tokens (n-<hex>, mapped uuids/IPs/morefs) can contain short originals
  // by chance; mask them — but only those that do not occur in the original text,
  // so a leaked original uuid/IP is never masked away.
  const outText = JSON.stringify(out).replace(
    new RegExp(`n-[0-9a-f]{10}|${UUID}|\\b10\\.\\d+\\.\\d+\\.\\d+\\b|fd00::[0-9a-f:]+|\\b[a-z]+-[a-z]?\\d+\\b`, 'g'),
    (m) => (origText.includes(m) ? m : '\u0000'));
  const leaks = [];
  let exempt = 0, checked = 0;
  for (const s of changed) {
    if (s.length < 4) continue;
    if (vocab.includes(s)) { exempt++; continue; } // schema word / preserved literal, not identifying
    checked++;
    const needle = JSON.stringify(s).slice(1, -1); // as it would appear inside the JSON text
    if (outText.includes(needle)) leaks.push(s.length > 60 ? s.slice(0, 60) + '…' : s);
  }
  t?.diagnostic(`leak check: ${checked} originals checked, ${exempt} exempt (substring of keys/preserved literals)`);
  assert.deepEqual(leaks, [], 'original strings leaked into sanitized output');
  return { checked, exempt };
}

async function shapeOf(text, name) {
  const ds = await app.ingestBlob(new Blob([text]), name);
  return {
    objectCount: ds.objectCount,
    edges: ds.graph.edges,
    dangling: ds.graph.dangling,
    byType: ds.inventory().byType.map(({ key, count }) => ({ key, count })),
  };
}

// ----------------------------------------------------------------------
// (a) rule-by-rule
// ----------------------------------------------------------------------

test('sanitize: names map deterministically and identically in fields and refs', () => {
  const { out } = sanitizeExport(fixture(), { key: KEY });
  const pool = out.Pool[0], vs = out.VirtualService[0];
  assert.equal(pool.name, h('VSfortest-pool'));
  assert.equal(out.Cloud[1].name, h('vCenterCloud'));
  assert.equal(vs.name, h('web vs/prod'));
  assert.equal(out.DebugVirtualService[0].name, vs.name);
  assert.equal(vs.pool_ref, `/api/pool/?tenant=admin&name=${h('VSfortest-pool')}&cloud=${h('vCenterCloud')}`);
  assert.equal(pool.cloud_ref, `/api/cloud/?tenant=admin&name=${out.Cloud[1].name}`);
  // url + #fragment form: origin replaced, uuid mapped, fragment name-mapped
  assert.equal(vs.pool_group_ref, `https://controller.example/api/pool/${pool.uuid}#${pool.name}`);
  // ?name= percent-decoded before mapping; other params kept verbatim, in order
  assert.equal(vs.vsvip_ref, `/api/vsvip/${out.VsVip[0].uuid}?name=${h('v ip')}&tenant=admin`);
  assert.equal(out.VsVip[0].name, h('v ip'));
  assert.equal(vs.se_group_ref, '/api/serviceenginegroup/?name=Default-Group&include_name=true');
  assert.equal(vs.http_policies[0].http_policy_set_ref, `/api/httppolicyset/?tenant=admin&name=${h('ghost-policy')}`);
  assert.equal(vs.http_policies[0].index, 11);
  // free text and hostnames are name-mapped
  assert.equal(pool.description, h('owned by alice'));
  assert.equal(pool.servers[0].hostname, h('web01.corp.local'));
  assert.equal(out.User[0].email, h('alice@corp.example'));
  assert.equal(out.User[0].username, out.User[0].name, 'equal inputs map equally');
});

test('sanitize: uuids keep their shape and runtime objects keep their config uuid', () => {
  const { out } = sanitizeExport(fixture(), { key: KEY });
  const pool = out.Pool[0];
  assert.match(pool.uuid, new RegExp(`^pool-${UUID}$`));
  assert.notEqual(pool.uuid, 'pool-' + U.pool);
  // vCenter morefs keep type + numeric shape and map identically standalone and embedded
  const net = out.Network[0];
  assert.match(net.vcenter_moref, /^dvportgroup-\d+$/);
  assert.notEqual(net.vcenter_moref, 'dvportgroup-12');
  assert.match(net.host_moref, /^host-\d+$/);
  assert.match(net.uuid, new RegExp(`^${net.vcenter_moref}-cloud-${UUID}$`));
  assert.equal(out.NetworkRuntime[0].uuid, net.uuid);
  assert.equal(out.DebugVirtualService[0].uuid, out.VirtualService[0].uuid);
  // the same embedded uuid maps the same wherever it appears
  const cloudU = out.Cloud[1].uuid.slice('cloud-'.length);
  assert.ok(out.Network[0].uuid.endsWith(cloudU));
  assert.equal(out.Cloud[1].url, '/api/cloud/' + out.Cloud[1].uuid);
  assert.equal(out.VirtualService[0].url, '/api/virtualservice/' + out.VirtualService[0].uuid);
  assert.equal(out.VirtualService[0].vrf_context_ref, '/api/vrfcontext/' + out.VrfContext[1].uuid);
  // non-canonical ids keep their type prefix; built-in ids stay
  assert.equal(out.VsVip[0].uuid, 'vsvip-' + h('1'));
  assert.equal(out.User[0].uuid, 'user-' + h('1'));
  assert.equal(out.Tenant[0].uuid, 'admin');
  assert.equal(out.Tenant[0].url, '/api/tenant/admin');
  assert.equal(out.SystemConfiguration[0].uuid, h('default'));
  assert.equal(out.META.cluster_uuid.slice(0, 8), 'cluster-');
  assert.match(out.META.cluster_uuid, new RegExp(`^cluster-${UUID}$`));
});

test('sanitize: built-ins, enums, numbers, booleans, null, empty and key order preserved', () => {
  const src = fixture();
  const { out } = sanitizeExport(src, { key: KEY });
  assert.equal(out.Cloud[0].name, 'Default-Cloud');
  assert.deepEqual(out.VrfContext.map((v) => v.name), ['global', 'global', 'management']);
  assert.equal(out.HealthMonitor[0].name, 'System-HTTP');
  assert.equal(out.Pool[0].health_monitor_refs[0], '/api/healthmonitor/?tenant=admin&name=System-HTTP');
  assert.equal(out.Tenant[0].name, 'admin');
  assert.equal(out.VirtualService[0].fqdn, '*');
  assert.equal(out.Pool[0].lb_algorithm, 'LB_ALGORITHM_LEAST_CONNECTIONS');
  assert.equal(out.Cloud[1].vtype, 'CLOUD_VCENTER');
  assert.equal(out.Pool[0].servers[0].ip.type, 'V4');
  assert.equal(out.Pool[0].servers[0].port, 8443);
  assert.equal(out.Pool[0].servers[0].enabled, true);
  assert.equal(out.Pool[0].servers[1].ratio, null);
  assert.equal(out.Tenant[0].description, '');
  assert.equal(out.SystemConfiguration[0].token_refresh_interval, 5);
  assert.deepEqual(Object.keys(out), Object.keys(src));
  assert.deepEqual(Object.keys(out.Pool[0]), Object.keys(src.Pool[0]));
  assert.deepEqual(out.META.version, src.META.version);
  for (const k of ['order', 'url_encode', 'use_tenant', 'upgrade_mode', 'encrypted_sensitive_fields']) assert.deepEqual(out.META[k], src.META[k]);
});

test('sanitize: secrets and blobs are redacted', () => {
  const { out, stats } = sanitizeExport(fixture(), { key: KEY });
  const sc = out.SystemConfiguration[0];
  assert.equal(out.Cloud[1].vcenter_configuration.password, REDACTED);
  for (const k of ['password', 'unix_crypt_password', 'backup_passphrase']) assert.equal(out.User[0][k], REDACTED, k);
  for (const k of ['ssh_key', 'hmac_key', 'api_key', 'aes_key']) assert.equal(sc[k], REDACTED, k);
  assert.equal(sc.snmp_configuration.community, REDACTED);
  assert.equal(out.Network[0].labels[0].key, REDACTED, 'exact `key`');
  assert.equal(out.Network[0].labels[0].value, h('team-payments'));
  assert.equal(out.SSLKeyAndCertificate[0].key, REDACTED, 'secret key wins over blob');
  assert.equal(out.SSLKeyAndCertificate[0].certificate.certificate, REDACTED_BLOB);
  assert.equal(sc.blob, REDACTED_BLOB);
  assert.equal(out.CertificateManagementProfile[0].script_params[1].value, REDACTED, 'is_sensitive param');
  assert.equal(out.CertificateManagementProfile[0].script_params[0].value, h('acme-admin'));
  for (const k of ['cert_data', 'salt', 'test_string']) assert.equal(out.META[k], REDACTED, k);
  assert.equal(stats.redacted.meta, 3);
  assert.equal(stats.redacted.blob, 2);
  assert.equal(stats.redacted.secret, 12);
  assert.ok(stats.mapped.name > 0 && stats.mapped.ref > 0 && stats.mapped.uuid > 0);
  assert.ok(stats.preserved.enum > 0 && stats.preserved.builtin > 0 && stats.preserved.meta > 0);
});

test('sanitize: IPs map to private ranges deterministically', () => {
  const { out, stats } = sanitizeExport(fixture(), { key: KEY });
  const server = out.Pool[0].servers[0].ip.addr;
  assert.match(server, /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/);
  assert.notEqual(server, '192.168.10.5');
  assert.equal(out.VsVip[0].vip[0].ip_address.addr, server, 'same IP -> same mapped IP');
  assert.match(out.Pool[0].servers[1].ip.addr, /^fd00::/);
  assert.match(out.Network[0].cidr, /^10\.\d+\.\d+\.\d+\/16$/);
  assert.equal(out.Network[0].netmask, '255.255.255.0');
  assert.equal(out.SystemConfiguration[0].ntp_servers[0].server.addr, '0.0.0.0');
  assert.equal(stats.unique.ipv6, 1);
});

test('sanitize: same key -> identical output; different/no key -> different mapping; input untouched', () => {
  const src = fixture();
  const before = JSON.stringify(src);
  const a = sanitizeExport(src, { key: KEY }).out;
  const b = sanitizeExport(fixture(), { key: KEY }).out;
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(src), before, 'input not mutated');
  const c = sanitizeExport(fixture(), { key: 'other' }).out;
  assert.notEqual(c.Pool[0].name, a.Pool[0].name);
  const r1 = sanitizeExport(fixture()).out, r2 = sanitizeExport(fixture()).out;
  assert.notEqual(r1.Pool[0].name, r2.Pool[0].name, 'default key is random per run');
  assert.equal(r1.VirtualService[0].pool_ref.includes(r1.Pool[0].name), true);
});

// ----------------------------------------------------------------------
// (b) leak + (c) shape
// ----------------------------------------------------------------------

test('sanitize: no mapped/redacted original leaks (fixture)', (t) => {
  const src = fixture();
  const { out } = sanitizeExport(src, { key: KEY });
  const { checked } = assertNoLeaks(src, out, JSON.stringify(src), t);
  assert.ok(checked > 20);
});

test('sanitize: graph shape identical after sanitization (fixture)', async () => {
  const text = JSON.stringify(fixture());
  const { out } = sanitizeExport(JSON.parse(text), { key: KEY });
  const before = await shapeOf(text, 'fixture.json');
  const after = await shapeOf(JSON.stringify(out, null, '\t'), 'fixture.sanitized.json');
  assert.ok(before.edges > 10 && before.dangling > 0, 'fixture exercises resolved and dangling refs');
  assert.deepEqual(after, before);
});

const REAL = process.env.AVI_REAL_EXPORT;
const realReadable = !!REAL && existsSync(REAL);

test('sanitize: real export (AVI_REAL_EXPORT) leaks nothing and keeps graph shape', { skip: !realReadable && 'AVI_REAL_EXPORT not set' }, async (t) => {
  const text = readFileSync(REAL, 'utf8');
  const src = JSON.parse(text);
  const { out } = sanitizeExport(src, {});
  assertNoLeaks(src, out, text, t);
  const before = await shapeOf(text, 'real.json');
  const after = await shapeOf(JSON.stringify(out, null, '\t'), 'real.sanitized.json');
  t.diagnostic(`shape: ${JSON.stringify({ ...before, byType: before.byType.length + ' types' })}`);
  assert.deepEqual(after, before);
});

test('golden corpus loads with its version and a resolved graph', async () => {
  const text = readFileSync(new URL('../../examples/golden/avi-30.2.5.sanitized.json', import.meta.url), 'utf8');
  assert.ok(!text.includes('-----BEGIN'), 'no PEM material');
  const ds = await app.ingestBlob(new Blob([text]), 'avi-30.2.5.sanitized.json');
  assert.equal(ds.version(), '30.2.5');
  assert.ok(ds.objectCount > 1000 && ds.graph.edges > 1000);
});
