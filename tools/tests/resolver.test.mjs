// Reference grammar, identity, and the qualified-name resolution ladder
// (docs/DESIGN_REVIEW.md, Loop 1). One minimal repro per Loop-1 defect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../extract-app.mjs';

const { parseRef, RefGraph, ingestBlob, generateExport, nodeKey, keyType } = app;

const strip = (p) => { if (!p) return p; const { raw, ...rest } = p; return rest; };

test('ref grammar: every accepted form', () => {
  const table = [
    // collection + query: the form controller exports use (L1-1)
    ['/api/pool/?tenant=admin&name=web&cloud=c1', { objectType: 'pool', name: 'web', tenant: 'admin', cloud: 'c1' }],
    ['https://ctrl/api/pool?name=web', { objectType: 'pool', name: 'web' }],
    // item path
    ['/api/pool/pool-1a2b', { objectType: 'pool', uuid: 'pool-1a2b' }],
    // item + fragment (include_name)
    ['https://ctrl/api/pool/pool-1a2b#web', { objectType: 'pool', uuid: 'pool-1a2b', name: 'web' }],
    // item + query
    ['/api/vsvip/vsvip-1?name=v%20ip&tenant=t', { objectType: 'vsvip', uuid: 'vsvip-1', name: 'v ip', tenant: 't' }],
    // bare name
    ['admin', { name: 'admin' }],
    // percent-encoded specials inside the name
    ['/api/pool/?name=a%26b%3Dc%3Fd%23e', { objectType: 'pool', name: 'a&b=c?d#e' }],
    // form-encoded space; a literal '+' survives as nameAlt
    ['/api/pool/?name=a+b', { objectType: 'pool', name: 'a b', nameAlt: 'a+b' }],
    // empty qualifiers are ignored, unknown params too
    ['/api/pool/?tenant=&name=p&include_name=true', { objectType: 'pool', name: 'p' }],
    // type is case-insensitive
    ['/api/VsVip/?name=x', { objectType: 'vsvip', name: 'x' }],
    // malformed escapes degrade to the literal text
    ['/api/pool/?name=50%', { objectType: 'pool', name: '50%' }],
  ];
  for (const [ref, want] of table) assert.deepEqual(strip(parseRef(ref)), want, ref);
  assert.equal(parseRef(''), null);
  assert.equal(parseRef('   '), null);
  assert.equal(parseRef(null), null);
});

test('L1-1: collection-query refs resolve (they were all dangling)', () => {
  const g = new RefGraph();
  g.addObject('VirtualService', { name: 'vs', uuid: 'virtualservice-1', tenant_ref: '/api/tenant/?name=admin', pool_ref: '/api/pool/?tenant=admin&name=web' });
  g.addObject('Pool', { name: 'web', uuid: 'pool-1', tenant_ref: '/api/tenant/?name=admin' });
  g.addObject('Tenant', { name: 'admin', uuid: 'admin' });
  g.resolve();
  const e = g.outgoingOf('VirtualService/virtualservice-1').find((x) => x.field === 'pool_ref');
  assert.equal(e.state, 'resolved');
  assert.equal(e.to, 'Pool/pool-1');
  assert.equal(e.resolvedBy, 'name');
  assert.equal(g.dangling, 0);
});

test('L1-2: a uuid shared by Network and NetworkRuntime keeps both objects, each with its own slice', async () => {
  const text = JSON.stringify({
    Network: [{ name: 'pg', uuid: 'dvportgroup-1-cloud-x', url: '/api/network/dvportgroup-1-cloud-x' }],
    NetworkRuntime: [{ name: 'pg', uuid: 'dvportgroup-1-cloud-x', url: '/api/networkruntime/dvportgroup-1-cloud-x' }],
    VIMgrNWRuntime: [{ name: 'pg', uuid: 'dvportgroup-1-cloud-x' }],
    Pool: [{ name: 'p', uuid: 'pool-1', placement_networks: [{ network_ref: '/api/network/dvportgroup-1-cloud-x' }] }],
  });
  const ds = await ingestBlob(new Blob([text]), 't.json');
  assert.equal(ds.objectCount, 4);
  assert.deepEqual(ds.selfCheck(), []);
  assert.equal(JSON.parse(ds.getRaw('Network/dvportgroup-1-cloud-x')).url, '/api/network/dvportgroup-1-cloud-x');
  assert.equal(JSON.parse(ds.getRaw('NetworkRuntime/dvportgroup-1-cloud-x')).url, '/api/networkruntime/dvportgroup-1-cloud-x');
  // A typed ref picks its own type; a bare uuid lookup prefers the config object.
  const e = ds.graph.outgoingOf('Pool/pool-1')[0];
  assert.equal(e.to, 'Network/dvportgroup-1-cloud-x');
  assert.equal(ds.graph.canonicalize('dvportgroup-1-cloud-x'), 'Network/dvportgroup-1-cloud-x');
  assert.equal(ds.graph.sharedUuids, 1);
});

test('L1-3: the same name in three clouds resolves per cloud, never first-writer-wins', () => {
  const g = new RefGraph();
  for (const c of ['c1', 'c2', 'c3']) {
    g.addObject('VrfContext', { name: 'global', uuid: 'vrfcontext-' + c, tenant_ref: '/api/tenant/?name=admin', cloud_ref: '/api/cloud/?tenant=admin&name=' + c });
  }
  for (const c of ['c1', 'c2', 'c3']) {
    g.addObject('Network', { name: 'n-' + c, uuid: 'network-' + c, tenant_ref: '/api/tenant/?name=admin', cloud_ref: '/api/cloud/?name=' + c, vrf_context_ref: '/api/vrfcontext/?tenant=admin&name=global&cloud=' + c });
  }
  g.resolve();
  for (const c of ['c1', 'c2', 'c3']) {
    const e = g.outgoingOf('Network/network-' + c).find((x) => x.field === 'vrf_context_ref');
    assert.equal(e.to, 'VrfContext/vrfcontext-' + c, c);
  }
});

test('unqualified name: the source object\'s cloud breaks a tie; nothing does → ambiguous', () => {
  const g = new RefGraph();
  for (const c of ['c1', 'c2']) {
    g.addObject('VrfContext', { name: 'global', uuid: 'vrfcontext-' + c, tenant_ref: '/api/tenant/?name=admin', cloud_ref: '/api/cloud/?name=' + c });
  }
  g.addObject('Network', { name: 'n', uuid: 'network-1', tenant_ref: '/api/tenant/?name=admin', cloud_ref: '/api/cloud/?name=c2', vrf_context_ref: '/api/vrfcontext/?name=global' });
  g.addObject('AlertConfig', { name: 'ac', uuid: 'alertconfig-1', tenant_ref: '/api/tenant/?name=admin', obj_ref: '/api/vrfcontext/?name=global' });
  g.resolve();
  assert.equal(g.outgoingOf('Network/network-1').find((e) => e.field === 'vrf_context_ref').to, 'VrfContext/vrfcontext-c2');
  const amb = g.outgoingOf('AlertConfig/alertconfig-1').find((e) => e.field === 'obj_ref');
  assert.equal(amb.state, 'ambiguous');
  assert.deepEqual([...amb.candidates].sort(), ['VrfContext/vrfcontext-c1', 'VrfContext/vrfcontext-c2']);
  assert.equal(g.ambiguous, 1);
});

test('tenant ladder: own tenant first, then admin, never another tenant', () => {
  const g = new RefGraph();
  g.addObject('HealthMonitor', { name: 'hm', uuid: 'hm-admin', tenant_ref: '/api/tenant/?name=admin' });
  g.addObject('HealthMonitor', { name: 'hm', uuid: 'hm-t1', tenant_ref: '/api/tenant/?name=t1' });
  g.addObject('HealthMonitor', { name: 'shared', uuid: 'hm-shared', tenant_ref: '/api/tenant/?name=admin' });
  g.addObject('HealthMonitor', { name: 'other', uuid: 'hm-t2', tenant_ref: '/api/tenant/?name=t2' });
  g.addObject('HealthMonitor', { name: 'other', uuid: 'hm-t3', tenant_ref: '/api/tenant/?name=t3' });
  g.addObject('Pool', {
    name: 'p', uuid: 'pool-1', tenant_ref: '/api/tenant/?name=t1',
    a_ref: '/api/healthmonitor/?name=hm', b_ref: '/api/healthmonitor/?name=shared', c_ref: '/api/healthmonitor/?tenant=t9&name=hm',
    d_ref: '/api/healthmonitor/?name=other', e_ref: '/api/healthmonitor/?tenant=t9&name=other',
  });
  g.resolve();
  const by = Object.fromEntries(g.outgoingOf('Pool/pool-1').map((e) => [e.field, e]));
  assert.equal(by.a_ref.to, 'HealthMonitor/hm-t1');
  assert.equal(by.a_ref.resolvedBy, 'name');
  assert.equal(by.b_ref.to, 'HealthMonitor/hm-shared');
  assert.equal(by.b_ref.resolvedBy, 'name-admin');
  assert.equal(by.c_ref.to, 'HealthMonitor/hm-admin', 'admin objects are visible from any tenant');
  assert.equal(by.c_ref.resolvedBy, 'name-admin');
  assert.equal(by.d_ref.state, 'dangling', 'only other tenants have it: not visible from t1');
  assert.equal(by.e_ref.state, 'dangling', 'explicit tenant that has no such object');
});

test('unique name anywhere resolves when the ref carries no qualifier', () => {
  const g = new RefGraph();
  g.addObject('SSLProfile', { name: 'only-one', uuid: 'sslprofile-1', tenant_ref: '/api/tenant/?name=t7' });
  g.addObject('VirtualService', { name: 'vs', uuid: 'vs-1', tenant_ref: '/api/tenant/?name=t1', ssl_profile_ref: '/api/sslprofile/?name=only-one' });
  g.resolve();
  const e = g.outgoingOf('VirtualService/vs-1').find((x) => x.field === 'ssl_profile_ref');
  assert.equal(e.to, 'SSLProfile/sslprofile-1');
  assert.equal(e.resolvedBy, 'name-unique');
});

test('L1-4/L1-5: unidentified objects are counted; blank uuids do not collapse distinct objects', async () => {
  const text = JSON.stringify({
    Pool: [{ name: 'a', uuid: '' }, { name: 'b', uuid: '  ' }, { lb_algorithm: 'x' }, 'not-an-object', { name: 'c', uuid: 'pool-c' }],
  });
  const ds = await ingestBlob(new Blob([text]), 't.json');
  assert.equal(ds.objectCount, 3);
  assert.equal(ds.report.skippedNoIdentity, 1);
  assert.equal(ds.report.skippedNonObject, 1);
  assert.equal(ds.report.skippedByType.get('Pool'), 1);
  assert.deepEqual(ds.graph.allOfType('Pool').map((n) => n.name).sort(), ['a', 'b', 'c']);
  assert.deepEqual(ds.selfCheck(), []);
});

test('node keys: Type/uuid, or Type/~tenant:name when there is no uuid', () => {
  assert.equal(nodeKey('Pool', 'pool-1', 'admin', 'p'), 'Pool/pool-1');
  assert.equal(nodeKey('Pool', null, 'admin', 'p'), 'Pool/~admin:p');
  assert.equal(nodeKey('Pool', null, null, 'p'), 'Pool/~:p');
  assert.equal(keyType('Pool/~admin:a/b'), 'Pool');
});

test('a duplicate object supersedes the earlier copy and its edges', () => {
  const g = new RefGraph();
  g.addObject('Pool', { name: 'p', uuid: 'pool-1', health_monitor_refs: ['/api/healthmonitor/?name=old'] });
  g.addObject('Pool', { name: 'p', uuid: 'pool-1', health_monitor_refs: ['/api/healthmonitor/?name=new'] });
  g.addObject('HealthMonitor', { name: 'new', uuid: 'hm-new' });
  g.resolve();
  assert.equal(g.duplicateKeys, 1);
  const out = g.outgoingOf('Pool/pool-1');
  assert.equal(out.length, 1);
  assert.equal(out[0].to, 'HealthMonitor/hm-new');
  assert.equal(g.dangling, 0);
});

test('property: every generated reference resolves to its intended target (3 seeds)', async () => {
  const started = performance.now();
  let refs = 0;
  for (const seed of [1, 7, 42]) {
    const g = generateExport({ objects: 4000, seed, defects: seed === 7 });
    const ds = await ingestBlob(new Blob([JSON.stringify(g.data)]), 'gen.json');
    assert.deepEqual(ds.selfCheck(), [], 'seed ' + seed);
    for (const it of g.intents) {
      const e = ds.graph.outgoingOf(it.from).find((x) => x.field === it.field);
      const got = !e ? 'missing' : e.state === 'resolved' ? e.to : e.state;
      assert.equal(got, it.expect, `seed ${seed}: ${it.from} ${it.field}`);
      refs++;
    }
  }
  assert.ok(refs > 10_000, refs + ' refs checked');
  assert.ok(performance.now() - started < 10_000, 'property test budget');
});

test('dependency graph: impact walks incoming edges and skips tenant/cloud fan-out', () => {
  const g = new RefGraph();
  g.addObject('Tenant', { name: 'admin', uuid: 'tenant-admin' });
  g.addObject('HealthMonitor', { name: 'hm', uuid: 'hm-1', tenant_ref: '/api/tenant/?name=admin' });
  g.addObject('Pool', { name: 'p', uuid: 'pool-1', tenant_ref: '/api/tenant/?name=admin', health_monitor_refs: ['/api/healthmonitor/?name=hm'] });
  g.addObject('VirtualService', { name: 'vs', uuid: 'vs-1', tenant_ref: '/api/tenant/?name=admin', pool_ref: '/api/pool/?name=p' });
  g.addObject('VirtualServiceRuntime', { name: 'vs', uuid: 'vs-1', pool_ref: '/api/pool/?name=p' });
  g.resolve();
  const imp = g.impactOf('HealthMonitor/hm-1');
  assert.deepEqual(imp.nodes.map((n) => n.key + '@' + n.depth).sort(), ['HealthMonitor/hm-1@0', 'Pool/pool-1@1', 'VirtualService/vs-1@2']);
  const tenantImpact = g.impactOf('Tenant/tenant-admin');
  assert.equal(tenantImpact.nodes.length, 1, 'tenant membership is not a dependency');
  const out = g.dependencyGraph('VirtualService/vs-1', { direction: 'out' });
  assert.ok(out.nodes.some((n) => n.type === 'Tenant'), 'tenant edges included unless skipped');
});
