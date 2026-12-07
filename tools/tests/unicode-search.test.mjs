// Search v2: Unicode tokens, long identifiers, length-safe snippets, natural sort.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../extract-app.mjs';

const { tokenizeQuery, normalizeText, searchSnippets, ingestBlob, searchDataset, cmpVals, MAX_TOKEN_LENGTH } = app;

test('tokenizer keeps letters and digits of any script', () => {
  assert.deepEqual(tokenizeQuery('プール-東京'), ['プール-東京']);
  assert.deepEqual(tokenizeQuery('über'), ['über'], 'not "ber" (L2-5)');
  assert.deepEqual(tokenizeQuery('ÜBER pool'), ['über', 'pool']);
  assert.deepEqual(tokenizeQuery('10.0.1.11:8080'), ['10.0.1.11', '8080']);
  assert.deepEqual(tokenizeQuery('ｗｅｂ'), ['web'], 'full-width folds via NFKC');
});

test('tokens longer than MAX_TOKEN_LENGTH are split into findable parts', () => {
  const long = 'x'.repeat(MAX_TOKEN_LENGTH + 10) + '-tail';
  const toks = tokenizeQuery(long);
  assert.ok(toks.includes('tail'));
  assert.ok(toks.every((t) => t.length <= MAX_TOKEN_LENGTH));
});

async function load() {
  const longUuid = 'applicationpersistenceprofile-b8b51647-937b-4901-aede-648ad95ad1a9';
  const text = JSON.stringify({
    Pool: [
      { name: 'プール-東京', uuid: 'pool-1' },
      { name: 'über-pool', uuid: 'pool-2' },
      { name: 'number-cruncher', uuid: 'pool-3' },
      { name: 'İstanbul-web', uuid: 'pool-4', description: 'İİİ then web' },
    ],
    ApplicationPersistenceProfile: [{ name: 'p', uuid: longUuid }],
  });
  return { ds: await ingestBlob(new Blob([text]), 'u.json'), longUuid };
}

test('Unicode names are searchable and do not over-match', async () => {
  const { ds } = await load();
  assert.equal((await searchDataset(ds, 'プール')).total, 1);
  assert.equal((await searchDataset(ds, '東京')).total, 1);
  const uber = await searchDataset(ds, 'über');
  assert.equal(uber.total, 1);
  assert.equal(uber.results[0].node.name, 'über-pool', 'does not match "number"');
});

test('a full long uuid is found (L2-6)', async () => {
  const { ds, longUuid } = await load();
  assert.equal((await searchDataset(ds, longUuid)).total, 1);
});

test('snippets stay aligned when lower-casing changes string length (L2-9)', async () => {
  const raw = '{"description":"İİİ then web"}';
  assert.notEqual(normalizeText(raw).length, raw.length, 'precondition: İ lower-cases to 2 code units');
  const [s] = searchSnippets(raw, 'web');
  assert.equal(s.match, 'web');
  assert.equal(s.field, 'description');
  const { ds } = await load();
  const r = await searchDataset(ds, 'web');
  assert.equal(r.results[0].snippets[0].match.toLowerCase(), 'web');
});

test('query text is literal, never a pattern', async () => {
  const { ds } = await load();
  for (const q of ['.*', '(a|b)', '[', '\\', '$^']) {
    const r = await searchDataset(ds, q);
    assert.ok(r.total >= 0, q);
  }
  assert.equal(searchSnippets('{"a":"x(y"}', '(y')[0]?.match, '(y');
});

test('natural, total ordering for sorting (L3-6)', () => {
  const names = ['vs-10', 'vs-2', 'vs-1', 'vs-100', null, 'VS-3'];
  const sorted = [...names].sort(cmpVals);
  assert.deepEqual(sorted, ['vs-1', 'vs-2', 'VS-3', 'vs-10', 'vs-100', null]);
  // transitivity on mixed values (the old comparator had 9 < 10 < "1a" < 9)
  const mixed = ['9', '10', '1a', 9, 10];
  const a = [...mixed].sort(cmpVals), b = [...mixed].reverse().sort(cmpVals);
  assert.deepEqual(a.map(String), b.map(String));
});
