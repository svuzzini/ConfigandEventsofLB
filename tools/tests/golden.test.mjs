// Golden suite: every sanitized export in examples/golden/ must match its
// manifest exactly, pass the integrity self-check, and stay under the
// dangling canary. Regenerate manifests with `npm run golden` and review the diff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { goldenFiles, computeManifest } from '../golden-manifest.mjs';

const CANARY = 0.05; // config-sourced dangling refs / all refs

const files = goldenFiles();

test('there is at least one golden export', () => {
  assert.ok(files.length >= 1);
});

for (const f of files) {
  const name = f.data.split('/').pop();
  test('golden: ' + name, async () => {
    assert.ok(existsSync(f.manifest), 'manifest missing — run `npm run golden`');
    const want = JSON.parse(readFileSync(f.manifest, 'utf8'));
    const got = await computeManifest(f.data);
    assert.deepEqual(got.selfCheck, [], 'integrity self-check');
    const ratio = got.refs.configDangling / Math.max(1, got.refs.edges);
    assert.ok(ratio <= CANARY, `dangling canary: ${(ratio * 100).toFixed(1)}% of refs from config objects dangle (limit ${CANARY * 100}%)`);
    assert.ok((got.types.VirtualService ?? 0) > 0, 'VirtualService present');
    assert.deepEqual(got, want, 'manifest drift — if intended, run `npm run golden` and review the diff');
  });
}
