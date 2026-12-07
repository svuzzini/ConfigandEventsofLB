// Secrets are masked for display, never indexed, and never appear in snippets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../extract-app.mjs';

const { isSensitiveKey, isBlob, scrub, MASK, ingestBlob, searchDataset, generateExport, detectColumns } = app;

test('sensitive key table', () => {
  const yes = ['password', 'backup_passphrase', 'private_key', 'key', 'secret', 'client_secret', 'auth_token', 'token',
    'community', 'psk', 'aes_key', 'hmac_key', 'api_key', 'ssh_key', 'session_key', 'encryption_key', 'salt', 'passwd'];
  const no = ['pool_ref', 'ssl_key_and_certificate_refs', 'key_ref', 'name', 'keyword', 'monkey', 'key_size',
    'token_ref', 'tokens_refs', 'description', 'certificate', 'public_key_hash'];
  for (const k of yes) assert.ok(isSensitiveKey(k), k);
  for (const k of no) assert.ok(!isSensitiveKey(k), k);
});

test('blob detection: PEM and long base64, not ordinary long text', () => {
  assert.ok(isBlob('-----BEGIN CERTIFICATE-----\n' + 'A'.repeat(300)));
  assert.ok(isBlob('QUJD'.repeat(200)));
  assert.ok(!isBlob('short'));
  assert.ok(!isBlob('word '.repeat(200)), 'long prose is not a blob');
  assert.ok(isBlob('abcd'.repeat(200)), 'unbroken alphanumerics of that length are treated as encoded data');
  assert.ok(isBlob(('QUJD'.repeat(16) + '\n').repeat(12)), 'line-wrapped base64');
});

test('scrub masks nested secrets and counts them; refs and empty values are left alone', () => {
  const o = {
    name: 'u', password: 'hunter2', nested: { list: [{ private_key: 'pk' }, { token: '' }] },
    key_ref: '/api/x/?name=k', key: 'k1',
  };
  const r = scrub(o);
  assert.equal(r.masked, 3);
  assert.equal(r.obj.password, MASK);
  assert.equal(r.obj.nested.list[0].private_key, MASK);
  assert.equal(r.obj.nested.list[1].token, '');
  assert.equal(r.obj.key_ref, '/api/x/?name=k');
  assert.equal(o.password, 'hunter2', 'input is not mutated');
});

test('dataset: display is masked by default, reveal is explicit, search text drops secrets and blobs', async () => {
  const g = generateExport({ objects: 1000, seed: 5 });
  const ds = await ingestBlob(new Blob([JSON.stringify(g.data)]), 'gen.json');
  const ccu = ds.graph.allOfType('CloudConnectorUser')[0];
  const masked = ds.displayObj(ccu.key);
  assert.equal(masked.obj.password, MASK);
  assert.equal(masked.obj.private_key, MASK);
  assert.ok(masked.masked >= 2);
  const shown = ds.displayObj(ccu.key, { reveal: true });
  assert.equal(shown.obj.password, g.secrets.password);
  assert.ok(shown.maskable >= 2, 'reveal still reports how many fields are sensitive');

  for (const key of ds.raws.keys()) {
    const t = ds.searchText(key);
    for (const s of Object.values(g.secrets)) assert.ok(!t.includes(s.slice(0, 16)), key);
    assert.ok(!t.includes('-----BEGIN'), 'no PEM in the index: ' + key);
  }
  const idx = await ds.searchIndex();
  const vocab = new Set(idx.tokens);
  assert.ok(!vocab.has(g.secrets.token.toLowerCase()), 'secret token not in the vocabulary');
  assert.equal((await searchDataset(ds, g.secrets.token)).total, 0);
  assert.equal((await searchDataset(ds, 'Gen3rated-P@ssw0rd')).total, 0);
  // …but the objects themselves remain findable by name
  assert.ok((await searchDataset(ds, 'ccu-1')).total >= 1);
});

test('table columns never pick a sensitive field', () => {
  const sample = Array.from({ length: 10 }, (_, i) => ({ name: 'u' + i, password: 'p' + i, token: 't' + i, enabled: i % 2 === 0 }));
  const cols = detectColumns(sample);
  assert.ok(!cols.includes('password') && !cols.includes('token'), cols.join(','));
  assert.ok(cols.includes('enabled'));
});
