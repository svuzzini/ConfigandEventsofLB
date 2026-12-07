#!/usr/bin/env node
/**
 * Golden manifests: the expected shape of every sanitized export in
 * examples/golden/. A manifest pins object/type counts, edge states, how refs
 * were resolved, and hygiene counts — so any resolver/taxonomy/rule change
 * shows up as a reviewable diff.
 *
 *   node tools/golden-manifest.mjs          # (re)write *.manifest.json
 *   node tools/golden-manifest.mjs --check  # exit 1 if any manifest is stale
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { app } from './extract-app.mjs';

export const GOLDEN_DIR = fileURLToPath(new URL('../examples/golden/', import.meta.url));
// Hygiene "now" is pinned so certificate-expiry counts do not drift with the calendar.
export const GOLDEN_NOW = Date.UTC(2026, 0, 1);

export function goldenFiles() {
  return readdirSync(GOLDEN_DIR).filter((f) => f.endsWith('.sanitized.json')).sort()
    .map((f) => ({ data: join(GOLDEN_DIR, f), manifest: join(GOLDEN_DIR, f.replace(/\.sanitized\.json$/, '.manifest.json')) }));
}

export async function computeManifest(path) {
  const ds = await app.ingestBlob(new Blob([readFileSync(path)]), path);
  const g = ds.graph;
  const resolvedBy = {};
  for (const list of g.incoming.values()) for (const e of list) resolvedBy[e.resolvedBy] = (resolvedBy[e.resolvedBy] ?? 0) + 1;
  const danglingByClassField = {};
  for (const e of g.danglingEdges()) {
    const k = g.nodes.get(e.from).cls + ' ' + e.field;
    danglingByClassField[k] = (danglingByClassField[k] ?? 0) + 1;
  }
  const h = ds.hygiene({ now: GOLDEN_NOW });
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return {
    controller: ds.version(),
    objects: ds.objectCount,
    types: sorted(Object.fromEntries(g.types().map((t) => [t.key, t.count]))),
    classes: sorted(Object.fromEntries(ds.inventory().byClass.map((b) => [b.key, b.count]))),
    report: { ...ds.report, skippedByType: sorted(Object.fromEntries(ds.report.skippedByType)) },
    duplicates: g.duplicateKeys,
    sharedUuids: g.sharedUuids,
    refs: ds.refStats(),
    resolvedBy: sorted(resolvedBy),
    danglingByClassField: sorted(danglingByClassField),
    hygiene: sorted(Object.fromEntries(h.rules.map((r) => [r.ruleId, r.count]))),
    selfCheck: ds.selfCheck(),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const f of goldenFiles()) {
    const m = JSON.stringify(await computeManifest(f.data), null, 2) + '\n';
    const old = existsSync(f.manifest) ? readFileSync(f.manifest, 'utf8') : null;
    if (old === m) { console.log('unchanged ' + f.manifest); continue; }
    if (check) { stale++; console.error('STALE ' + f.manifest); continue; }
    writeFileSync(f.manifest, m);
    console.log((old ? 'updated   ' : 'created   ') + f.manifest);
  }
  process.exit(stale ? 1 : 0);
}
