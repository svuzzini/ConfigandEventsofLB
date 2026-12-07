// Scanner and parser robustness, dates across time zones, prototype-safe names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { app } from '../extract-app.mjs';

const { ingestBlob, parseAviTime } = app;
const load = (text) => ingestBlob(new Blob([text]), 't.json');

test('L1-7: an oversized type key degrades to a counted skip instead of throwing', async () => {
  const big = 'X'.repeat(5000);
  const ds = await load('{"' + big + '":[{"name":"a","uuid":"x-1"}],"Pool":[{"name":"p","uuid":"pool-1"}]}');
  assert.equal(ds.objectCount, 1);
  assert.equal(ds.report.skippedBadKey, 1);
  assert.deepEqual(ds.selfCheck(), []);
});

test('L1-7: escaped characters in type keys are decoded', async () => {
  const ds = await load('{"Po\\u006fl":[{"name":"p","uuid":"pool-1"}],"Virtual\\"Service":[{"name":"v","uuid":"v-1"}]}');
  assert.deepEqual(ds.graph.types().map((t) => t.key).sort(), ['Pool', 'Virtual"Service']);
});

test('prototype-like type and field names are ordinary data (L2-8)', async () => {
  // Hand-written JSON: a "__proto__" key in an object literal would set the prototype instead.
  const ds = await load('{"constructor":[{"name":"c","uuid":"c-1"}],"__proto__":[{"name":"p","uuid":"p-1"}],'
    + '"toString":[{"name":"t","uuid":"t-1","hasOwnProperty_ref":"/api/tostring/?name=t"}]}');
  assert.equal(ds.objectCount, 3);
  assert.deepEqual(ds.selfCheck(), []);
  const inv = ds.inventory();
  assert.equal(inv.byType.length, 3);
  assert.equal(ds.graph.outgoingOf('toString/t-1')[0].to, 'toString/t-1');
});

test('truncated and malformed files fail with a position, never a partial dataset', async () => {
  await assert.rejects(load('{"Pool":[{"name":"p","uuid":"pool-1"}'), (e) => typeof e.offset === 'number');
  await assert.rejects(load('[1,2,3]'));
  await assert.rejects(load(''));
});

test('non-object array entries and scalar top-level values are tolerated', async () => {
  const ds = await load('{"Pool":[1,"two",null,{"name":"p","uuid":"pool-1"}],"META":{"version":{"Version":"30.2.5"}},"Flag":true}');
  assert.equal(ds.objectCount, 1);
  assert.equal(ds.report.skippedNonObject, 3);
  assert.equal(ds.version(), '30.2.5');
});

test('chunk boundaries anywhere give identical results', async () => {
  const text = JSON.stringify({ Pool: Array.from({ length: 50 }, (_, i) => ({ name: 'p"\\' + i, uuid: 'pool-' + i, note: '{[}]' })) });
  const whole = await load(text);
  // Blob.stream() chunking is fixed, so emulate small chunks via many Blob parts.
  const parts = [];
  for (let i = 0; i < text.length; i += 7) parts.push(text.slice(i, i + 7));
  const split = await ingestBlob(new Blob(parts), 't.json');
  assert.equal(split.objectCount, whole.objectCount);
  assert.deepEqual([...split.raws.values()], [...whole.raws.values()]);
});

test('parseAviTime: Avi form is UTC; ISO with offsets is honoured; junk is null', () => {
  const T = Date.UTC(2035, 9, 21, 20, 26, 47);
  assert.equal(parseAviTime('2035-10-21 20:26:47').getTime(), T);
  assert.equal(parseAviTime('2035-10-21T20:26:47Z').getTime(), T);
  assert.equal(parseAviTime('2035-10-21 22:26:47+02:00').getTime(), T);
  assert.equal(parseAviTime('2035-10-21 22:26:47 +0200').getTime(), T);
  assert.equal(parseAviTime('2035-10-21 20:26:47.500').getTime(), T + 500);
  assert.equal(parseAviTime('not a date'), null);
  assert.equal(parseAviTime(12345), null);
});

test('parseAviTime gives the same instant in every host time zone (L2-7)', () => {
  const loader = fileURLToPath(new URL('../extract-app.mjs', import.meta.url));
  const script = `const { app } = await import(${JSON.stringify('file://' + loader)});`
    + `process.stdout.write(app.parseAviTime('2035-10-21 20:26:47').toISOString());`;
  for (const TZ of ['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Chatham', 'Europe/London']) {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '2035-10-21T20:26:47.000Z', TZ);
  }
});
