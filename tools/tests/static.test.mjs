// Source-level invariants of avi-analyzer.html (CLAUDE.md "Invariants").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { app } from '../extract-app.mjs';

const html = readFileSync(new URL('../../avi-analyzer.html', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const script = html.match(/<script type="module" id="app">([\s\S]*?)<\/script>/)[1];

test('no control characters in the source (browser and Node run the same bytes, L1-6)', () => {
  const bad = html.match(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/);
  assert.equal(bad, null, bad && 'control char U+' + bad[0].charCodeAt(0).toString(16) + ' at ' + bad.index);
});

test('Content-Security-Policy is exactly the reviewed policy', () => {
  const m = html.match(/<meta http-equiv="Content-Security-Policy"\s+content="([^"]+)">/);
  assert.ok(m, 'CSP meta present');
  assert.equal(m[1], "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
  assert.equal((html.match(/<meta[^>]*http-equiv="Content-Security-Policy"/gi) ?? []).length, 1, 'only one policy');
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
});

test('exactly one app module, no external resources', () => {
  assert.equal((html.match(/<script\b/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<script[^>]+src=/);
  assert.doesNotMatch(html, /<link\b/);
  assert.doesNotMatch(html, /\b(src|href)="https?:/);
});

test('innerHTML only at the allowlisted JSON highlighter', () => {
  const lines = script.split('\n').filter((l) => /\.innerHTML\s*=/.test(l));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /innerHTML-allowlisted/);
  assert.doesNotMatch(script, /insertAdjacentHTML|outerHTML\s*=|document\.write/);
});

test('no persistence, network or dynamic code APIs', () => {
  for (const re of [/localStorage/, /sessionStorage/, /indexedDB/, /\bfetch\(/, /XMLHttpRequest/, /new WebSocket/, /\beval\(/, /new Function\(/, /sendBeacon/, /document\.cookie/]) {
    assert.doesNotMatch(script, re, String(re));
  }
});

test('version stamp agrees everywhere', () => {
  assert.equal(app.APP_VERSION, pkg.version);
  assert.match(html, new RegExp('Config Analyzer v' + pkg.version.split('.')[0]));
});

test('pure core imports without a DOM and exposes the stable API', () => {
  for (const name of ['parseRef', 'RefGraph', 'Dataset', 'ingestBlob', 'scanBlob', 'ConfigScanner', 'runHygiene', 'searchDataset',
    'buildSearchIndex', 'searchSnippets', 'generateExport', 'classifyType', 'scrub', 'parseAviTime', 'cmpVals', 'APP_VERSION']) {
    assert.ok(name in app, name);
  }
});
