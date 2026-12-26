import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { Production } from '../server/agents/production.ts';
import { validateVideoRequest } from '../server/providers/video-request.ts';
import { agentReview, authorizeRun, checkedRun } from '../server/agents/run-approval.ts';
import { createOpenTvAgentTools } from '../server/agents/pi-tools.ts';
import { TurnGuard } from '../server/agents/turn-guard.ts';
import { activeCharge, chargeScope } from '../server/agents/charge.ts';
import type { CanvasNode, ModelDescriptor } from '../shared/types.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ProjectStore } from '../server/projects/store.ts';
import { ProviderService, createWorkflowProviderAdapter } from '../server/providers/store.ts';
import { checkReferenceReview } from '../server/providers/reference-inputs.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { confirmRun, reviewRun } from '../server/workflows/run-review.ts';
import { makeValidPng, VALID_MP4_BUFFER, VALID_PNG_BUFFER, VALID_WAV_BUFFER } from './fixtures/media.ts';

const provider = { id: 'local-minimax-h3', kind: 'local-video' as const, name: 'H3', enabled: true,
  baseUrl: 'https://bridge.example.test', notes: 'engine=comfyui;ref2va=companion' };
const model = 'local/minimax-h3-ref2va';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'production-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new ProjectStore(dir);
  const service = new ProviderService(join(dir, 'config.json'));
  await service.upsertProvider({ id: 'opendesign-account', enabled: false });
  await service.upsertProvider(provider);
  const { project, canvas } = await store.createProject({ name: 'Offline' });
  const ids = [project.id, canvas.id] as const;
  const asset = await store.saveAssetBuffer(project.id, { filename: 'hero.png', kind: 'image', buffer: VALID_PNG_BUFFER, role: 'reference' });
  const { node: source } = await store.addNode(...ids, { type: 'image', data: { outputAssets: [asset], status: 'completed' } });
  const { node } = await store.addNode(...ids, { type: 'video', data: {
    model, mode: 'reference-to-video', providerId: provider.id, prompt: 'Waves', videoTreatment: 'normal',
  } });
  await store.connectNodes(...ids, { source: source.id, target: node.id, targetHandle: 'ref_image' });
  const current = await store.getCanvas(...ids);
  const models = await service.listModels({ providerId: provider.id });
  const adapter = createWorkflowProviderAdapter(service);
  const executor = new WorkflowExecutor(store, adapter);
  return { store, service, ids, node, current, models, project, adapter, executor };
}

test('H3 confirmation expires when the reviewed roles or image order change', async t => {
  const { store, service, ids, models, node, current, project } = await fixture(t);
  const image = await store.saveAssetBuffer(ids[0], { filename: 'second.png', kind: 'image', buffer: makeValidPng(1, 2, 3) });
  const connected = 'node:' + current.nodes[0].id;
  const uploaded = 'asset:' + image.id;
  const review = async () => reviewRun(store, ...ids, { nodeIds: [node.id] }, (await store.getCanvas(...ids)).revision!,
    models, () => true, service);
  await store.updateNode(...ids, node.id, { data: { inputAssets: [{ ...image, role: 'reference' }],
    h3ImageOrder: [uploaded, connected], prompt: '@[hero.png] and @[second.png]' } });
  const first = await review();
  assert.equal(first.rows[0].h3?.prompt, '<Picture 2> and <Picture 1>');
  await store.updateNode(...ids, node.id, { data: { h3ImageOrder: [connected, uploaded],
    h3ReferenceRoles: { [connected]: 'character', [uploaded]: 'character' } } });
  const second = await review();
  assert.ok(second.rows[0].h3?.prompt.endsWith('<Picture 1> and <Picture 2>'));
  const latest = await store.getCanvas(...ids);
  assert.throws(() => confirmRun(second, { signature: first.signature, selections: {} }, latest, models, project));
  await store.updateNode(...ids, node.id, { data: { videoTreatment: 'auto' } });
  assert.equal((await review()).rows[0].h3?.pending, true);
});

test('H3 review binds linked images and the configured companion destination', async t => {
  const { store, service, ids, node, current, models, project, adapter, executor } = await fixture(t);
  const review = await reviewRun(store, ...ids, { nodeIds: [node.id] }, current.revision!, models, () => true, service);
  const checked = confirmRun(review, { signature: review.signature, selections: {} }, current, models, project);
  const refs = checked.referenceReviews.get(node.id);
  assert.equal(refs?.images, 1);
  assert.equal(refs?.host, 'bridge.example.test');
  const descriptor = models.find(m => m.id === model)!;
  const empty = { videos: [], audio: [], links: [] };
  assert.throws(() => checkReferenceReview(descriptor, { ...provider, baseUrl: 'https://changed.test' }, 1, empty, refs));
  assert.throws(() => checkReferenceReview(descriptor, provider, 2, empty, refs));
  assert.throws(() => checkReferenceReview(descriptor, { ...provider, notes: provider.notes + ';changed' }, 1, empty, refs));
  await assert.rejects(activeCharge.run({ tool: 'opentv_run_node', scope: null, canvasId: ids[1], nodes: [] },
    () => validateVideoRequest(descriptor, provider, { prompt: 'test', mode: 'reference-to-video', references: empty },
      false, async () => undefined)), /Review the references/);
  const generate = t.mock.method(adapter, 'generateVideo', async (req: Parameters<typeof adapter.generateVideo>[0]) => {
    checkReferenceReview(descriptor, provider, req.referenceImagePaths?.length ?? 0, req.references, req.referenceReview);
    return { outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }], model };
  });
  const { canvas } = await executor.runNode(...ids, node.id, { referenceReviews: checked.referenceReviews });
  assert.equal(generate.mock.callCount(), 1);
  t.mock.method(service, 'listModels', async () => models);
  const guard = new TurnGuard({ projectId: ids[0], canvasId: ids[1], revision: canvas.revision!, mode: 'auto',
    initialNodeIds: [node.id], selectedNodeIds: [], requiredProviderIds: { video: provider.id } }, 'again');
  const manual = await agentReview(store, service, canvas, guard, 'opentv_run_node', { nodeId: node.id });
  assert.equal(manual?.review.rows[0].references?.images, 1);
});

test('replacing an upstream image after review blocks dispatch even at the same count', async t => {
  const { store, service, ids, current, node, models } = await fixture(t);
  t.mock.method(service, 'listModels', async () => models);
  const guard = new TurnGuard({ projectId: ids[0], canvasId: ids[1], revision: current.revision!, mode: 'auto',
    initialNodeIds: current.nodes.map(n => n.id), selectedNodeIds: [], requiredProviderIds: {} }, 'continue');
  const args = { nodeId: node.id };
  const review = await agentReview(store, service, current, guard, 'opentv_run_node', args);
  assert.ok(review);
  const checked = await checkedRun(store, service, guard, 'opentv_run_node', args, review);
  await checked.verifyInputs(current, node);
  const replacement = await store.saveAssetBuffer(ids[0], {
    filename: 'next.png', kind: 'image', buffer: makeValidPng(0, 255, 0), role: 'reference',
  });
  current.nodes.find(n => n.type === 'image')!.data.outputAssets = [replacement];
  await assert.rejects(checked.verifyInputs(current, node), /References changed/);
});

test('H3 frame permission excludes other inputs and the companion route', async t => {
  const { service, ids, node, models } = await fixture(t);
  t.mock.method(service, 'listModels', async () => models);
  t.mock.method(service, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
  const production = new Production();
  const { targets } = await production.catalog(service);
  const frame = models.find(m => m.id === 'local/minimax-h3-fl2va')!;
  const token = targets.find(item => item.model === frame.id)!.token;
  const [id, canvasId] = ids;
  await production.status(service, id, { operations: ['node'], budgetUsd: 0, targets: [token] });
  const grant = production.current(id)!;
  await assert.rejects(production.reserve(service, id, canvasId, [node], grant, 'node'), /scope/);
  const shot = { ...node, data: { ...node.data, model: frame.id } };
  const lease = await production.reserve(service, id, canvasId, [shot], grant, 'node');
  await activeCharge.run({ tool: 'opentv_run_node', scope: null, canvasId, nodes: [], nodeId: node.id }, async () => {
    await assert.rejects(lease.dispatch(frame, provider, { hasInputs: true }), /scope/);
    await lease.dispatch(frame, provider, { hasInputs: true, framesOnly: true });
  });
  lease.finish();
});

for (const tool of ['run_node', 'run_workflow']) {
  for (const automatic of [false, true]) test(tool + ' uses reviewed H3 references, automatic=' + automatic, async t => {
    const { store, service, ids, current, node, adapter, executor, models } = await fixture(t);
    t.mock.method(service, 'listModels', async () => models);
    t.mock.method(service, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
    const production = new Production();
    const [projectId, canvasId] = ids;
    const { targets } = await production.catalog(service);
    if (automatic) await production.status(service, projectId, {
      operations: ['node', 'workflow'], budgetUsd: 0, targets: [targets.find(item => item.model === model)!.token],
    });
    const guard = new TurnGuard({ projectId, canvasId, revision: current.revision!, mode: 'auto',
      production: production.current(projectId), initialNodeIds: current.nodes.map(n => n.id),
      selectedNodeIds: [], requiredProviderIds: {} }, 'continue');
    const args = tool === 'run_node' ? { nodeId: node.id } : automatic ? { all: true } : { nodeIds: [node.id] };
    const ask = t.mock.fn(async (_detail: string, charge?: { settings?: string }) => {
      assert.match(charge?.settings ?? '', /bridge.example.test/);
      return true;
    });
    const charge = await authorizeRun(store, service, production, current, guard, 'opentv_' + tool, args,
      true, chargeScope(await service.getAccountStatus()), async () => models, () => true, () => {}, ask, 'review');
    assert.ok(charge);
    assert.equal(ask.mock.callCount(), automatic ? 0 : 1);
    const generate = t.mock.method(adapter, 'generateVideo', async (req: Parameters<typeof adapter.generateVideo>[0]) => {
      const descriptor = models.find(m => m.id === model)!;
      checkReferenceReview(descriptor, provider, req.referenceImagePaths?.length ?? 0, req.references, req.referenceReview);
      await activeCharge.getStore()?.production?.dispatch(descriptor, provider, { hasInputs: true });
      return { outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }], model };
    });
    const execute = () => activeCharge.run(charge, () => guard.invoke(store, tool, args, async () => {
      const result = tool === 'run_node'
        ? await executor.runNode(...ids, node.id, guard.executionOptions(node.id))
        : await executor.runWorkflow(...ids, { ...args, ...guard.executionOptions() });
      return { canvasRevision: result.canvas.revision };
    }));
    const pi = createOpenTvAgentTools({ projectStore: store, providers: service, executor, turn: guard })
      .find(item => item.name === 'opentv_' + tool)!;
    const result = await activeCharge.run(charge, () => pi.execute(args, {
      projectId, canvasId, mode: 'auto', signal: new AbortController().signal, confirm: async () => false,
    }));
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.equal(generate.mock.callCount(), 1);
    await assert.rejects(execute());
    assert.equal(generate.mock.callCount(), 1);
  });
}

test('batch reservation is atomic, project-bound and invalidated by account change and revocation', async t => {
  const { service, node } = await fixture(t);
  const p = { id: 'atlascloud', name: 'Paid', kind: 'atlascloud' as const, enabled: true, baseUrl: 'https://paid.test/v1' };
  const m = { id: 'image-test', providerId: p.id, providerKind: p.kind, modality: 'image', priceUnit: 'image', priceUsd: 0.25 } as ModelDescriptor;
  const image: CanvasNode = { ...node, type: 'image', data: { ...node.data, providerId: p.id, model: m.id, batchCount: 3 } };
  let userId = 'one';
  t.mock.method(service, 'getAccountStatus', async () => ({ signedIn: true, userId }));
  t.mock.method(service, 'listProviders', async () => [p]);
  t.mock.method(service, 'listModels', async () => [m, { ...m, id: 'unknown', priceUsd: undefined }]);
  t.mock.method(service, 'getAgentProviderApiKey', async () => 'private-test-key');
  const production = new Production();
  const { targets } = await production.catalog(service);
  assert.equal(targets.length, 1);
  assert.ok(!JSON.stringify(targets).includes('private-test-key'));
  const choice = { operations: ['node' as const], targets: [targets[0].token], budgetUsd: 1 };
  await production.status(service, 'a', choice);
  const grant = production.current('a')!;
  const reserve = (id = 'a') => production.reserve(service, id, 'c', [image], grant, 'node');
  await assert.rejects(production.reserve(service, 'a', 'c', [image], grant, 'workflow'), /scope/);
  await assert.rejects(production.reserve(service, 'a', 'c', [{ ...image, type: 'editor' }], grant, 'node'), /scope/);
  await assert.rejects(production.reserve(service, 'a', 'c', [image], grant, 'node', new Map(), new Set([image.id])), /scope/);
  assert.equal(production.summary('a').active?.reservedUsd, 0);
  await assert.rejects(grant.checkAssembly(), /scope/);
  await assert.rejects(reserve('b'), /changed/);
  const result = await Promise.allSettled([reserve(), reserve()]);
  const success = result.filter(r => r.status === 'fulfilled');
  assert.equal(success.length, 1);
  const lease = success[0].value;
  assert.equal(production.summary('a').active?.reservedUsd, 0.75);
  const charge = { tool: 'opentv_run_node', scope: null, canvasId: 'c', nodes: [], nodeId: image.id };
  const actual = { ...p, apiKey: 'private-test-key' };
  await activeCharge.run(charge, async () => {
    await assert.rejects(lease.dispatch(m, { ...p, apiKey: 'wrong' }, {}), /scope/);
    await assert.rejects(lease.dispatch(m, actual, { hasInputs: true }), /scope/);
  });
  lease.finish();
  assert.equal(production.summary('a').active?.reservedUsd, 0);
  const next = await reserve();
  await activeCharge.run(charge, async () => {
    for (let index = 0; index < 3; index++) await next.dispatch(m, actual, {});
    await assert.rejects(next.dispatch(m, actual, {}), /scope/);
  });
  next.finish();
  assert.equal(production.summary('a').active?.reservedUsd, 0.75);
  await assert.rejects(production.reserve(service, 'a', 'c', [{ ...image, id: 'other' }], grant, 'node'), /budget/);
  await assert.rejects(production.status(service, 'a', choice), /Revoke/);
  await production.status(service, 'a', null);
  await assert.rejects(next.check(), /changed/);
  t.mock.method(service, 'getAgentSessionIdentity', async () => ({ owner: 'owner', login: 'changed' }));
  await assert.rejects(production.status(service, 'a', choice));
  userId = 'two';
  await assert.rejects(production.status(service, 'a', choice));
});

test('storyboard inherits all three media kinds and invalidates approval on an endpoint edit', async t => {
  const { store, service, ids, models, current, node } = await fixture(t);
  const video = await store.saveAssetBuffer(ids[0], { filename: 'clip.mp4', kind: 'video', buffer: VALID_MP4_BUFFER, role: 'reference' });
  const audio = await store.saveAssetBuffer(ids[0], { filename: 'sound.wav', kind: 'audio', buffer: VALID_WAV_BUFFER, role: 'reference' });
  const { node: director } = await store.addNode(...ids, { type: 'director', data: {
    scriptShots: [{ id: 'one', index: 1, title: 'shot', scene: 'shore', visualPrompt: 'ocean', durationSec: 5, videoNodeId: node.id }],
    inputAssets: [video, audio],
  } });
  await store.updateCanvas(...ids, { edges: [{ id: 'photo', source: current.nodes[0].id, target: director.id }] });
  const canvas = await store.getCanvas(...ids);
  const review = () => reviewRun(store, ...ids, { nodeIds: [node.id] }, canvas.revision!, models, () => true, service);
  const first = await review();
  assert.deepEqual(first.rows[0].h3?.inputs.map(i => [i.tag, i.soundtrack]), [
    ['<Picture 1>', undefined], ['<Video 1>', '<Audio 1>'], ['<Audio 2>', undefined],
  ]);
  const ref = first.rows[0].references!;
  assert.deepEqual([ref.images, ref.videos, ref.audio], [1, 1, 1]);
  await service.upsertProvider({ ...provider, baseUrl: 'https://changed.test' });
  assert.notEqual((await review()).signature, first.signature);
});

test('native continue runs a reviewed workflow through the H3 adapter once without a selected node or execution scope', async t => {
  const home = await mkdtemp(join(tmpdir(), 'production-agent-'));
  const env = manageOpenDesignFixture(t, home);
  env.setEnvironment({ HOME: home, USERPROFILE: home, TMP: home, TEMP: home, OPENTV_HOME: home,
    OPENTV_PROJECTS_DIR: home, OPENTV_TELEMETRY: '0', OPENTV_PI_AGENT: '0' });
  const server = await createServer({ projectsDir: home, configPath: join(home, 'config.json'), templatesPath: join(home, 'templates.json'),
    enableWatcher: false, writeRuntimeState: false });
  env.trackStudio(server);
  const { store, providers, agentRuntime } = server;
  await providers.upsertProvider({ id: 'opendesign-account', enabled: false });
  await providers.upsertProvider(provider);
  const models = await providers.listModels({ providerId: provider.id });
  t.mock.method(providers, 'listModels', async () => models);
  t.mock.method(providers, 'listProviders', async () => [provider]);
  t.mock.method(providers, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
  const { project, canvas } = await store.createProject({ name: 'Auto' });
  const ids = [project.id, canvas.id] as const;
  const image = await store.saveAssetBuffer(project.id, { filename: 'hero.png', kind: 'image', buffer: VALID_PNG_BUFFER, role: 'reference' });
  const { node } = await store.addNode(...ids, { type: 'video', data: { model, mode: 'reference-to-video', inputAssets: [image],
    providerId: provider.id, prompt: 'Waves', videoTreatment: 'normal' } });
  const session = await agentRuntime.createSession(project.id, { agentId: 'opentv-native', modelId: 'test', mode: 'auto', permissionMode: 'auto' });
  const { targets } = await agentRuntime.production.catalog(providers);
  let turns = 0, submissions = 0;
  let lost = false;
  let singleId = node.id;
  let manual = true;
  let expiredId: string | undefined;
  const unsubscribe = agentRuntime.subscribeSession(project.id, session.id, value => {
    if (value.approvals?.length) expiredId = value.approvals[0].id;
  });
  t.after(unsubscribe);
  const timer = globalThis.setTimeout;
  const clock = t.mock.method(globalThis, 'setTimeout', (cb: () => void, ms: number, ...args: unknown[]) =>
    timer(cb, ms === 120_000 ? 100 : ms, ...args));
  t.mock.method(providers, 'generateText', async () => {
    if (++turns % 2 === 0) return { modelId: 'test', content: 'done', toolCalls: [] };
    return { modelId: 'test', content: '', toolCalls: [{ id: 'run-' + turns, type: 'function',
      function: { name: manual ? 'run_node' : 'run_workflow', arguments: JSON.stringify(manual ? { nodeId: singleId } : { all: true }) } }] };
  });
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = String(input);
    assert.ok(url.startsWith('http://127.0.0.1:8199/api/ref2va'));
    if (url.endsWith('/ref2va')) return Response.json({ origin: provider.baseUrl });
    if (url.endsWith('.mp4')) return new Response(VALID_MP4_BUFFER, { headers: { 'content-type': 'video/mp4' } });
    assert.equal(init?.method, 'POST');
    submissions++;
    if (lost) throw new Error('Lost response');
    return Response.json({ id: url.split('/').at(-1), prompt_id: 'offline' });
  });
  const send = () => server.app.request('/api/projects/' + project.id + '/agent/sessions/' + session.id + '/messages?wait=1', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '继续', canvasId: canvas.id }),
  });
  assert.equal((await send()).status, 200);
  clock.mock.restore();
  assert.ok(expiredId);
  assert.equal(agentRuntime.production.summary(project.id).pause, 'approval');
  assert.equal(submissions, 0);
  assert.equal(await agentRuntime.approveAction(project.id, session.id, expiredId, 'approve'), null);
  await agentRuntime.production.status(providers, project.id, { operations: ['node', 'workflow'], budgetUsd: 0, targets: [targets.find(t => t.model === model)!.token] });
  manual = false;
  turns = 0;
  for (let i = 0; i < 3; i++) {
    if (i === 2) {
      await store.addNode(...ids, { type: 'video', data: { ...node.data, prompt: 'Next shot', status: 'error' } });
    }
    const response = await send();
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(submissions, i === 2 ? 2 : 1, JSON.stringify(result.session.messages.slice(-3)));
    const output = (await store.getCanvas(...ids)).nodes.find(n => n.id === node.id)!;
    assert.equal(output.data.takeHistory?.length, 1);
  }
  lost = true;
  const { node: pending } = await store.addNode(...ids, { type: 'video', data: { ...node.data, prompt: 'Lost reply' } });
  await send();
  assert.equal(submissions, 3);
  const receipt = agentRuntime.production.summary(project.id).pending;
  assert.equal(receipt?.nodeId, pending.id);
  const restarted = new Production();
  await assert.rejects(restarted.checkPending(project, canvas.id, [pending]), /uncertain/);
  assert.deepEqual(restarted.summary(project.id).pending, receipt);
  await send();
  assert.equal(submissions, 3);
  const post = (suffix: string, origin: string, body: object) =>
    server.app.request('/api/projects/' + project.id + '/agent/production' + suffix, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
    });
  assert.equal((await post('', 'https://untrusted.example', {})).status, 403);
  assert.equal((await post('/reconcile', 'http://localhost', { ...receipt, verifiedFailed: false })).status, 409);
  assert.equal((await post('/reconcile', 'http://localhost', { ...receipt, verifiedFailed: true })).status, 200);
  assert.equal(submissions, 3);
  assert.equal((await post('/reconcile', 'http://localhost', { ...receipt, verifiedFailed: true })).status, 409);
  lost = false;
  await send();
  assert.equal(submissions, 4);
  manual = true;
  singleId = (await store.addNode(...ids, { type: 'video', data: { ...node.data, prompt: 'One more' } })).node.id;
  await send();
  assert.equal(submissions, 5);
  await send();
  assert.equal(submissions, 5);
  const paid = { ...provider, id: 'atlascloud', kind: 'atlascloud', baseUrl: 'https://paid.example.test' };
  const preset = { id: 'paid-test', providerId: paid.id, providerKind: paid.kind, modality: 'image', priceUnit: 'image', priceUsd: 1 };
  t.mock.method(providers, 'listProviders', async () => [paid]);
  t.mock.method(providers, 'listModels', async () => [preset]);
  t.mock.method(providers, 'getAgentProviderApiKey', async () => 'fixture');
  const prod = agentRuntime.production;
  prod.revoke(project.id);
  const catalog = await prod.catalog(providers);
  await prod.status(providers, project.id, { operations: ['node'], budgetUsd: 0, targets: [catalog.targets[0].token] });
  await assert.rejects(prod.reserve(providers, project.id, canvas.id, [{ ...node, type: 'image',
    data: { ...node.data, model: preset.id, providerId: paid.id, inputAssets: [] } }], prod.current(project.id)!, 'node'), /budget/);
  assert.equal(prod.summary(project.id).active?.reservedUsd, 0);
  assert.equal(submissions, 5);
});

test('remembered scope restores only unused budget and blocks an interrupted reservation', async t => {
  const { service, store, node, project } = await fixture(t);
  const id = project.id;
  const provider = { id: 'atlascloud', name: 'Paid', kind: 'atlascloud' as const, enabled: true, baseUrl: 'https://paid.test/v1' };
  const model = { id: 'test', providerId: provider.id, providerKind: provider.kind, modality: 'image', priceUnit: 'image', priceUsd: 1 } as ModelDescriptor;
  const image: CanvasNode = { ...node, type: 'image', data: { ...node.data, providerId: provider.id, model: model.id } };
  t.mock.method(service, 'getAccountStatus', async () => ({ signedIn: false }));
  t.mock.method(service, 'listProviders', async () => [provider]);
  t.mock.method(service, 'listModels', async () => [model]);
  t.mock.method(service, 'getAgentProviderApiKey', async () => 'fake-secret');
  const start = () => new Production(service.configPath, store);
  const first = start();
  const choice = { operations: ['node' as const], budgetUsd: 2, targets: [(await first.catalog(service)).targets[0].token] };
  await first.status(service, id, choice);
  assert.equal(await start().restore(service, id), undefined);
  first.revoke(id);
  await first.status(service, id, { ...choice, remember: true });
  const lease = await first.reserve(service, id, 'c', [image], first.current(id)!, 'node');
  await assert.rejects(start().restore(service, id), /uncertain/);
  await activeCharge.run({ tool: 'opentv_run_node', scope: null, canvasId: 'c', nodes: [], nodeId: image.id },
    () => lease.dispatch(model, { ...provider, apiKey: 'fake-secret' }, {}));
  lease.finish();
  const second = start();
  const grant = await second.restore(service, id);
  assert.equal(grant?.reservedUsd, 1);
  await assert.rejects(second.reserve(service, id, 'c', [image, image], grant!, 'node'), /budget/);
  assert.equal(await start().restore(service, 'other'), undefined);
  provider.baseUrl = 'https://other.test';
  assert.equal(await start().restore(service, id), undefined);
  await assert.rejects(second.reserve(service, id, 'c', [image], grant!, 'node'), /changed/);
  provider.baseUrl = 'https://paid.test/v1';
  await first.status(service, id, null);
  assert.equal(await start().restore(service, id), undefined);
});

test('existing Seedance workflow reviews and submits H3 only after a trusted approval', async t => {
  const { service, store, ids, node, models, adapter, executor } = await fixture(t);
  await service.updateUserSettings({ preferRunPodH3: true });
  const { canvas } = await store.updateNode(...ids, node.id, { data: { model: 'bytedance/seedance-2.0', providerId: 'openrouter' } });
  t.mock.method(service, 'listModels', async () => models);
  t.mock.method(service, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
  const guard = new TurnGuard({ projectId: ids[0], canvasId: ids[1], revision: canvas.revision!, mode: 'auto',
    selectedNodeIds: [], initialNodeIds: canvas.nodes.map(n => n.id), requiredProviderIds: {} }, 'continue');
  const args = { nodeIds: [node.id], approved: true, preferRunPodH3: false, explicit: true };
  const generate = t.mock.method(adapter, 'generateVideo', async (req: Parameters<typeof adapter.generateVideo>[0]) => {
    assert.equal(req.model, model);
    assert.equal(req.providerId, provider.id);
    assert.equal(req.mode, 'reference-to-video');
    assert.ok(req.referenceReview);
    return { outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }], model };
  });
  const authorize = async (approve: boolean) => authorizeRun(store, service, new Production(), canvas, guard, 'opentv_run_workflow',
    args, false, chargeScope(await service.getAccountStatus()), async () => models, () => false, () => {}, async detail => {
      assert.ok(detail);
      return approve;
    }, 'review');
  assert.equal(await authorize(false), undefined);
  assert.equal(generate.mock.callCount(), 0);
  assert.equal((await store.getCanvas(...ids)).revision, canvas.revision);
  const charge = await authorize(true);
  assert.equal(charge?.nodes[0].model, model);
  assert.ok(charge);
  await activeCharge.run(charge, () => guard.invoke(store, 'run_workflow', args, () =>
    executor.runWorkflow(...ids, { ...args, ...guard.executionOptions() })));
  assert.equal(generate.mock.callCount(), 1);
});
