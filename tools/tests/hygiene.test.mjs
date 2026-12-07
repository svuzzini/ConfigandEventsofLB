// Hygiene rules: a rule table over generated exports plus mutation tests —
// one targeted change to a healthy export must produce exactly one finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../extract-app.mjs';

const { ingestBlob, generateExport, RULES, classifyType, isBuiltin } = app;
const NOW = Date.UTC(2026, 0, 1);

async function load(data) {
  return ingestBlob(new Blob([JSON.stringify(data)]), 't.json');
}
const counts = (report, scope) => Object.fromEntries(report.rules.filter((r) => !scope || r.scope === scope).map((r) => [r.ruleId, r.count]));

test('a healthy generated export has zero findings', async () => {
  const g = generateExport({ objects: 3000, seed: 11, now: NOW });
  const ds = await load(g.data);
  const h = ds.hygiene({ now: NOW });
  assert.deepEqual(counts(h), {});
  assert.equal(h.total, 0);
});

test('planted defects produce exactly the expected findings, split by scope', async () => {
  const g = generateExport({ objects: 3000, seed: 7, defects: true, now: NOW });
  const ds = await load(g.data);
  const h = ds.hygiene({ now: NOW });
  assert.deepEqual(counts(h, 'config'), g.expected.findings);
  assert.deepEqual(counts(h, 'nonconfig'), g.expected.nonconfig);
  assert.equal(h.configTotal, Object.values(g.expected.findings).reduce((a, b) => a + b, 0));
  for (const r of h.rules) {
    assert.ok(RULES[r.ruleId], r.ruleId);
    for (const f of r.findings) {
      assert.ok(f.detail.length > 10, 'every finding explains itself');
      assert.ok(['high', 'medium', 'low'].includes(f.confidence));
      assert.ok(Array.isArray(f.evidence));
    }
  }
});

function base() {
  return {
    Tenant: [{ name: 'admin', uuid: 'tenant-admin' }],
    HealthMonitor: [
      { name: 'System-HTTP', uuid: 'hm-sys', tenant_ref: '/api/tenant/?name=admin' },
      { name: 'hm-app', uuid: 'hm-app', tenant_ref: '/api/tenant/?name=admin' },
    ],
    Pool: [{ name: 'p', uuid: 'pool-1', tenant_ref: '/api/tenant/?name=admin', health_monitor_refs: ['/api/healthmonitor/?name=hm-app'] }],
    SSLKeyAndCertificate: [{ name: 'c', uuid: 'cert-1', tenant_ref: '/api/tenant/?name=admin', certificate: { not_after: '2030-01-01 00:00:00' } }],
    VirtualService: [{
      name: 'vs', uuid: 'vs-1', enabled: true, tenant_ref: '/api/tenant/?name=admin',
      pool_ref: '/api/pool/?tenant=admin&name=p', ssl_key_and_certificate_refs: ['/api/sslkeyandcertificate/?name=c'],
    }],
  };
}

test('mutation: baseline is clean and built-ins are never "unused"', async () => {
  const h = (await load(base())).hygiene({ now: NOW });
  assert.deepEqual(counts(h), {});
});

const MUTATIONS = [
  ['dangling-reference', (d) => { d.VirtualService[0].pool_ref = '/api/pool/?tenant=admin&name=gone'; d.Pool = []; delete d.HealthMonitor; }],
  ['orphaned-pool', (d) => { d.Pool.push({ name: 'lonely', uuid: 'pool-2', tenant_ref: '/api/tenant/?name=admin', health_monitor_refs: ['/api/healthmonitor/?name=hm-app'] }); }],
  ['unused-healthmonitor', (d) => { d.HealthMonitor.push({ name: 'hm-spare', uuid: 'hm-spare', tenant_ref: '/api/tenant/?name=admin' }); }],
  ['unused-certificate', (d) => { d.SSLKeyAndCertificate.push({ name: 'c2', uuid: 'cert-2', certificate: { not_after: '2030-01-01 00:00:00' } }); }],
  ['disabled-virtualservice', (d) => { d.VirtualService[0].enabled = false; }],
  ['expired-certificate', (d) => { d.SSLKeyAndCertificate[0].certificate.not_after = '2025-12-31 23:59:59'; }],
  ['expiring-certificate', (d) => { d.SSLKeyAndCertificate[0].certificate.not_after = '2026-01-15 00:00:00'; }],
  ['default-certificate-in-use', (d) => {
    d.SSLKeyAndCertificate.push({ name: 'System-Default-Cert', uuid: 'cert-sys', certificate: { not_after: '2030-01-01 00:00:00' } });
    d.VirtualService[0].ssl_key_and_certificate_refs.push('/api/sslkeyandcertificate/?name=System-Default-Cert');
  }],
  ['dangling-reference-out-of-scope', (d) => { d.VirtualService[0].pool_group_ref = '/api/poolgroup/?tenant=other&name=pg'; }],
  ['dangling-reference-nonconfig', (d) => { d.VirtualServiceRuntime = [{ name: 'vs', uuid: 'vs-1', pool_ref: '/api/pool/?name=gone' }]; }],
  ['ambiguous-reference', (d) => {
    // same name, same tenant, two clouds; the ref and its source name no cloud
    d.Cloud = [{ name: 'c1', uuid: 'cloud-c1' }, { name: 'c2', uuid: 'cloud-c2' }];
    for (const c of ['c1', 'c2']) {
      d.Pool.push({ name: 'dup', uuid: 'pool-' + c, tenant_ref: '/api/tenant/?name=admin', cloud_ref: '/api/cloud/?name=' + c, health_monitor_refs: ['/api/healthmonitor/?name=hm-app'] });
    }
    d.VirtualService[0].pool_group_ref = '/api/pool/?name=dup';
  }],
];

for (const [ruleId, mutate] of MUTATIONS) {
  test('mutation → ' + ruleId, async () => {
    const d = structuredClone(base());
    mutate(d);
    const h = (await load(d)).hygiene({ now: NOW });
    const got = counts(h);
    if (ruleId === 'ambiguous-reference') {
      // an ambiguous edge counts as a use of neither candidate
      assert.deepEqual(got, { 'ambiguous-reference': 1, 'orphaned-pool': 2 });
      return;
    }
    assert.deepEqual(got, { [ruleId]: 1 }, JSON.stringify(got));
  });
}

test('expiry uses UTC: half an hour before "now" is expired, in any host time zone', async () => {
  const d = base();
  d.SSLKeyAndCertificate[0].certificate.not_after = '2025-12-31 23:30:00';
  const h = (await load(d)).hygiene({ now: NOW });
  assert.deepEqual(counts(h), { 'expired-certificate': 1 });
});

test('taxonomy and built-in detection', () => {
  const table = {
    VirtualService: 'config', Pool: 'config', BotMapping: 'config', SomeFutureType: 'config',
    NetworkRuntime: 'runtime', VIMgrNWRuntime: 'runtime', VIMgrSEVMRuntime: 'runtime', SecureChannelMapping: 'runtime',
    DebugVirtualService: 'debug', DebugController: 'debug',
    Alert: 'operational', JobEntry: 'operational', AuthToken: 'operational',
    SystemDefaultObject: 'system',
  };
  for (const [t, cls] of Object.entries(table)) assert.equal(classifyType(t), cls, t);
  assert.equal(classifyType('constructor'), 'config', 'prototype names are ordinary types');
  assert.ok(isBuiltin('HealthMonitor', 'System-HTTP'));
  assert.ok(isBuiltin('Cloud', 'Default-Cloud'));
  assert.ok(isBuiltin('VrfContext', 'global'));
  assert.ok(!isBuiltin('Pool', 'global'));
  assert.ok(!isBuiltin('Pool', null));
});

test('findings are capped per rule while counts stay exact', async () => {
  const d = base();
  for (let i = 0; i < 700; i++) d.HealthMonitor.push({ name: 'spare-' + i, uuid: 'hm-s' + i, tenant_ref: '/api/tenant/?name=admin' });
  const h = (await load(d)).hygiene({ now: NOW });
  const r = h.rules.find((x) => x.ruleId === 'unused-healthmonitor');
  assert.equal(r.count, 700);
  assert.equal(r.findings.length, app.MAX_EXEMPLARS);
});
