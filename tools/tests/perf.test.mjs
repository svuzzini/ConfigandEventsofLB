// Performance budgets (docs/DESIGN_REVIEW.md, Loop 4). Opt-in: PERF=1 npm run perf:node
// Budgets are generous upper bounds for CI machines; the browser numbers
// (npm run perf) are the ones to compare release over release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../extract-app.mjs';

const enabled = process.env.PERF === '1';
const N = Number(process.env.PERF_OBJECTS ?? 100_000);

test('perf budgets at ' + N + ' objects', { skip: !enabled && 'set PERF=1 to run' }, async () => {
  const t = (label, ms) => { console.log(`  ${label.padEnd(28)} ${ms.toFixed(0).padStart(6)} ms`); return ms; };
  const g = app.generateExport({ objects: N, seed: 1, defects: true });
  const json = JSON.stringify(g.data);
  console.log(`  export size                  ${(json.length / 1e6).toFixed(1)} MB`);
  let s = performance.now();
  const ds = await app.ingestBlob(new Blob([json]), 'perf.json');
  const ingest = t('ingest', performance.now() - s);
  s = performance.now(); ds.hygiene(); const hyg = t('hygiene', performance.now() - s);
  s = performance.now(); await ds.searchIndex(); const idx = t('search index', performance.now() - s);
  s = performance.now(); await app.searchDataset(ds, 'vs-1'); const q = t('search (warm)', performance.now() - s);
  s = performance.now(); await ds.orderIndex('Pool', 'name', 'desc'); const sort = t('sort Pool by name', performance.now() - s);
  s = performance.now(); await ds.orderIndex('Pool', 'name', 'desc'); const cached = t('sort (cached)', performance.now() - s);
  const perK = N / 1000;
  assert.ok(ingest < 60 * perK, 'ingest ≤ 60 ms per 1k objects');
  assert.ok(hyg < 15 * perK, 'hygiene ≤ 15 ms per 1k objects');
  assert.ok(idx < 60 * perK, 'index ≤ 60 ms per 1k objects');
  assert.ok(q < 1000, 'warm search ≤ 1 s');
  assert.ok(sort < 10 * perK, 'sort ≤ 10 ms per 1k objects');
  assert.ok(cached < 5, 'cached sort ≤ 5 ms');
});
