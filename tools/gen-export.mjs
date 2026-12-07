#!/usr/bin/env node
/**
 * Write a deterministic synthetic Avi export (no real data) — the same
 * generator the property tests, #/perf and #/selftest use.
 *
 *   node tools/gen-export.mjs --objects 50000 --seed 1 [--defects] [--tenants 3] [--clouds 2] [--out file.json]
 *
 * With --intents, also writes <out>.intents.json (every top-level ref and the
 * object it is meant to resolve to) and the expected hygiene findings.
 */
import { writeFileSync } from 'node:fs';
import { app } from './extract-app.mjs';

const a = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) continue;
  const k = argv[i].slice(2);
  a[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
}
const opts = {
  objects: Number(a.objects ?? 2000), seed: Number(a.seed ?? 1), defects: !!a.defects,
  tenants: Number(a.tenants ?? 3), clouds: Number(a.clouds ?? 2),
};
const g = app.generateExport(opts);
const out = a.out ?? `generated-${opts.objects}-s${opts.seed}${opts.defects ? '-defects' : ''}.json`;
writeFileSync(out, JSON.stringify(g.data));
if (a.intents) writeFileSync(out.replace(/\.json$/, '') + '.intents.json', JSON.stringify({ intents: g.intents, expected: g.expected }, null, 1));
console.log(`wrote ${out} (${Object.values(g.data).filter(Array.isArray).reduce((n, l) => n + l.length, 0)} array entries)`);
