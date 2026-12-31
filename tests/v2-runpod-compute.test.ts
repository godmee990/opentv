import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultGpuIds } from '../shared/v2/runpod.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { beginRender, touchRunPodActivity } from '../server/v2/runpod-activity.ts';
import { rankGpuCandidates } from '../server/v2/runpod-client.ts';
import { runPodManager } from '../server/v2/runpod-manager.ts';

const key = 'synthetic-credential';
const gpu = { id: defaultGpuIds[0], memoryInGb: 32, securePrice: 1.6, stockStatus: 'High' };
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'compute-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = settingsStore(dir);
  store.update({ runpodAuto: { apiKey: key, templateId: 'template', idleShutdownMinutes: 2 } });
  const mock = { now: 1_000_000, active: 0, pending: 0, running: 0, ready: true, fallback: false, created: 0,
    deleted: 0, stopped: 0, switched: '', queueDown: false };
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url));
    const json = Response.json;
    if (path.pathname === '/api/ref2va') return json({ active: mock.active });
    if (path.pathname === '/queue') return mock.queueDown ? new Response(null, { status: 502 }) :
      json({ queue_running: Array(mock.running).fill(1), queue_pending: Array(mock.pending).fill(1) });
    if (path.pathname === '/system_stats') return json({ system: {} });
    if (path.pathname.endsWith('MiniMaxH3ReferencePack')) return json(mock.ready ? { MiniMaxH3ReferencePack: {} } : {});
    assert.equal(path.hostname, 'api.runpod.io');
    if (path.pathname === '/graphql') {
      assert.equal(path.searchParams.get('api_key'), key);
      const { query, variables } = JSON.parse(String(init?.body));
      if (query.includes('Account')) return json({ data: { myself: {
        networkVolumes: [{ id: 'q3gzmbb472', dataCenterId: 'DC1', name: 'vol' }],
        pods: [{ id: 'pod12345', name: 'existing', desiredStatus: 'RUNNING', costPerHr: 1.6, machine: { gpuDisplayName: gpu.id } }],
      } } });
      if (query.includes('Inventory')) {
        assert.deepEqual(variables.secure.dataCenterIds, ['DC1']);
        return json({ data: { gpuTypes: [{ ...gpu, secure: { stockStatus: 'High', uninterruptablePrice: 1.6 } }] } });
      }
      if (query.includes('Deploy')) {
        assert.deepEqual(variables.input.dataCenterIds, ['DC1']);
        assert.equal(variables.input.minMemoryInGb, 64);
        assert.equal(variables.input.templateId, 'template');
        assert.equal(variables.input.ports, '8188/http,22/tcp');
        assert.equal(variables.input.networkVolumeId, 'q3gzmbb472');
        mock.created++;
        return json({ data: { podFindAndDeployOnDemand: { id: 'pod12345' } } });
      }
      assert.match(query, /podStop/);
      mock.stopped++;
      return json({ data: { podStop: { id: 'pod12345' } } });
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + key);
    if (mock.fallback) return new Response(null, { status: 404 });
    if (init?.method === 'DELETE') mock.deleted++;
    else {
      assert.deepEqual(JSON.parse(String(init?.body)), { action: 'stop' });
      mock.stopped++;
    }
    return json({});
  };
  const manager = runPodManager(dir, send, { now: () => mock.now, pollMs: 2,
    switcher: async pod => { mock.switched = pod.id; } });
  t.after(manager.close);
  const post = (path: string, data = {}, method = 'POST') => manager.api.request('/' + path, { method, body: JSON.stringify(data) });
  async function phase(target: string) {
    for (let i = 0; i < 100; i++) {
      const { job } = await manager.status();
      if (job?.phase === target) return;
      if (job?.phase === 'failed') assert.fail(job.message);
      await delay(5);
    }
    assert.fail('Missing phase ' + target);
  }
  return { dir, store, mock, manager, post, phase };
}

test('GPU priority, regional availability, price, VRAM and unlimited budget', t => {
  const prefs = { ...setup(t).store.read().runpodAuto, dataCenterId: 'A' };
  const rows = [{ ...gpu, id: defaultGpuIds[1], securePrice: 0.4 }, gpu, { ...gpu, memoryInGb: 16 },
    { ...gpu, securePrice: 3 }, { ...gpu, stockStatus: 'Low', dataCenterId: 'B' }, { ...gpu, stockStatus: 'None' }];
  const ranked = rankGpuCandidates(rows, prefs);
  assert.deepEqual(ranked.candidates.map(g => g.id), defaultGpuIds.slice(0, 2));
  assert.equal(ranked.candidates[0].recommended, true);
  assert.deepEqual(ranked.rejected.map(g => g.reason), ['vram_too_low', 'over_budget', 'wrong_datacenter', 'out_of_stock']);
  assert.equal(rankGpuCandidates(rows, { ...prefs, maxHourlyPriceUsd: 0 }).candidates.length, 3);
  assert.equal(rankGpuCandidates([{ ...gpu, communityPrice: 1 }], { ...prefs, cloudType: 'ALL' }).candidates[0].hourlyUsd, 1);
});

test('credentials round trip, clamp, explicit clear and masked responses', async t => {
  const { post, store, manager } = setup(t);
  assert.equal(store.read().runpodAuto.idleShutdownMinutes, 5);
  for (const data of [{ apiKey: '' }, { idleShutdownMinutes: 500 }]) {
    const result = await post('settings', data, 'PUT');
    assert.equal(result.status, 200);
    assert.ok(!(await result.text()).includes(key));
    assert.equal(store.read().runpodAuto.apiKey, key);
  }
  assert.equal(store.read().runpodAuto.idleShutdownMinutes, 240);
  assert.ok(!JSON.stringify(await manager.status()).includes(key));
  await post('settings', { clearApiKey: true }, 'PUT');
  assert.equal(store.read().runpodAuto.apiKey, '');
});

test('preview is free, confirmation required, H3 readiness gates switch and activity resets idle termination', async t => {
  const { post, mock, phase, manager, dir, store } = setup(t);
  assert.equal((await post('provision')).status, 400);
  const preview = await (await post('provision', { dryRun: true })).json();
  assert.equal(preview.dataCenterId, 'DC1');
  assert.equal(preview.hourlyUsd, 1.6);
  assert.equal(mock.created, 0);
  mock.ready = false;
  assert.equal((await post('provision', { confirmed: true, preview })).status, 202);
  await phase('waiting_comfyui');
  assert.equal(mock.switched, '');
  mock.ready = true;
  await phase('ready');
  assert.equal(mock.created, 1);
  assert.equal(mock.switched, 'pod12345');
  assert.equal(store.read().localH3.podId, mock.switched);
  mock.now += 300_000;
  touchRunPodActivity(dir, mock.now);
  await manager.tick();
  assert.equal(mock.deleted, 0);
  mock.now += 299_000;
  mock.pending = 1;
  await manager.tick();
  assert.equal((await manager.status()).idleSeconds, 0);
  mock.pending = 0;
  mock.now += 300_000;
  await manager.tick();
  await manager.tick();
  assert.equal(mock.deleted, 1);
  assert.equal((await manager.status()).activePodId, undefined);
  assert.match((await manager.status()).lastAutoShutdownReason!, /terminate/);
});

test('cancel cleans up only a pod created by the job', async t => {
  const { post, mock, phase, manager } = setup(t);
  mock.ready = false;
  await post('provision', { confirmed: true });
  await phase('waiting_comfyui');
  await post('provision/cancel', { terminatePod: true });
  await phase('cancelled');
  assert.equal(mock.deleted, 1);
  assert.equal((await manager.status()).activePodId, undefined);
});

test('adopt, render, bridge, queue and fail-closed guards, force, GraphQL fallback and reset', async t => {
  const { post, mock, phase, manager, dir } = setup(t);
  const path = 'pods/pod12345';
  await post(path + '/adopt');
  await phase('ready');
  mock.now += 30_000;
  await post('idle/reset');
  assert.equal((await manager.status()).idleSeconds, 0);
  const finish = beginRender(dir);
  assert.equal((await post(path + '/stop')).status, 409);
  finish();
  for (const field of ['active', 'pending', 'running'] as const) {
    mock[field] = 1;
    assert.equal((await post(path, {}, 'DELETE')).status, 409);
    assert.equal((await post(path + '/stop')).status, 409);
    mock[field] = 0;
  }
  mock.queueDown = true;
  assert.equal((await post(path, {}, 'DELETE')).status, 409);
  mock.fallback = true;
  assert.equal((await post(path + '/stop', { force: true })).status, 200);
  assert.equal(mock.stopped, 1);
  assert.equal((await manager.status()).activePodId, undefined);
});
