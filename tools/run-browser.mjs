#!/usr/bin/env node
/**
 * Drive avi-analyzer.html in headless Chrome over the DevTools protocol — no
 * npm dependencies (Node >= 22 for the global WebSocket).
 *
 *   node tools/run-browser.mjs --route selftest          # exit 1 unless PASS
 *   node tools/run-browser.mjs --route perf --n 50000    # prints metrics JSON
 *   node tools/run-browser.mjs --load path/to/export.json  # load a file, print counts-only diagnostics
 *
 * Options: --html <file> (default ./avi-analyzer.html), --chrome <binary>,
 * --timeout <seconds> (default 120). Any uncaught page exception or CSP
 * violation fails the run.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = parseArgs(process.argv.slice(2));
const html = resolve(args.html ?? new URL('../avi-analyzer.html', import.meta.url).pathname);
const timeoutMs = Number(args.timeout ?? 120) * 1000;
if (typeof WebSocket !== 'function') fail('Node >= 22 is required (global WebSocket).');

const chromePath = args.chrome ?? process.env.CHROME_PATH ?? findChrome();
if (!chromePath) fail('Chrome not found; pass --chrome <path> or set CHROME_PATH.');

const profile = mkdtempSync(join(tmpdir(), 'avi-cdp-'));
const chrome = spawn(chromePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--allow-file-access-from-files',
  '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
chrome.stderr.on('data', (d) => { stderr += d; });

const problems = [];
let exitCode = 1;
try {
  const port = await waitForPort(profile);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const cdp = await connect(page.webSocketDebuggerUrl);
  cdp.on('Runtime.exceptionThrown', (p) => problems.push('exception: ' + (p.exceptionDetails.exception?.description ?? p.exceptionDetails.text)));
  cdp.on('Log.entryAdded', (p) => { if (p.entry.level === 'error') problems.push('console: ' + p.entry.text); });
  cdp.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') problems.push('console.error: ' + p.args.map((a) => a.value ?? a.description).join(' ')); });
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.enable');

  const base = pathToFileURL(html).href;
  const evaluate = async (expr) => (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value;
  const until = async (expr, what) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = await evaluate(expr);
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('timed out waiting for ' + what);
  };

  if (args.load) {
    await cdp.send('Page.navigate', { url: base });
    await until('document.readyState === "complete" && !!document.querySelector(\'input[type="file"]\')', 'app');
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type="file"]' });
    await cdp.send('DOM.setFileInputFiles', { nodeId, files: [resolve(args.load)] });
    await until('window.__aviDiagnostics && window.__aviDiagnostics() !== null', 'the export to load');
    const diag = await evaluate('window.__aviDiagnostics()');
    console.log(JSON.stringify(diag, null, 2));
    exitCode = problems.length === 0 && diag.selfCheck.length === 0 ? 0 : 1;
  } else if ((args.route ?? 'selftest') === 'perf') {
    await cdp.send('Page.navigate', { url: base + '#/perf?n=' + Number(args.n ?? 20000) });
    await until('document.title === "PERF DONE" || document.title === "PERF FAILED"', 'perf');
    const res = await evaluate('window.__perf');
    console.log(JSON.stringify(res, null, 2));
    exitCode = res && !res.error && problems.length === 0 ? 0 : 1;
  } else {
    await cdp.send('Page.navigate', { url: base + '#/selftest' });
    await until('document.title.startsWith("SELFTEST")', 'the self-test');
    const res = await evaluate('window.__selftest');
    for (const c of res.checks) console.log((c.ok ? '  ok   ' : '  FAIL ') + c.name + (c.ok || !c.detail ? '' : '\n         ' + c.detail));
    console.log(res.pass ? `SELFTEST PASS (${res.checks.length} checks, v${res.version})` : 'SELFTEST FAIL');
    exitCode = res.pass && problems.length === 0 ? 0 : 1;
  }
  cdp.close();
} catch (err) {
  problems.push(String(err && err.stack || err));
  if (stderr) problems.push('chrome stderr: ' + stderr.slice(-2000));
} finally {
  chrome.kill();
  await new Promise((r) => setTimeout(r, 200));
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
}
for (const p of problems) console.error('PROBLEM ' + p);
process.exit(problems.length ? 1 : exitCode);

// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    out[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return out;
}
function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find((p) => existsSync(p));
}
async function waitForPort(dir) {
  const f = join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 200; i++) {
    if (existsSync(f)) {
      const port = readFileSync(f, 'utf8').split('\n')[0].trim();
      if (port) return port;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Chrome did not start (no DevToolsActivePort)');
}
function connect(url) {
  return new Promise((resolveConn, reject) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map(), listeners = new Map();
    ws.onopen = () => resolveConn({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const n = ++id;
          pending.set(n, { res, rej });
          ws.send(JSON.stringify({ id: n, method, params }));
        });
      },
      on(event, fn) { listeners.set(event, fn); },
      close() { ws.close(); },
    });
    ws.onerror = (e) => reject(new Error('WebSocket error ' + (e.message ?? '')));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(msg.error.message)); else p.res(msg.result);
      } else if (msg.method && listeners.has(msg.method)) listeners.get(msg.method)(msg.params);
    };
  });
}
function fail(msg) { console.error(msg); process.exit(2); }
