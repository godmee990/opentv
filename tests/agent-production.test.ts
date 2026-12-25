import { Production } from '../server/agents/production.ts';
import { authorizeRun } from '../server/agents/run-approval.ts';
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
import { VALID_MP4_BUFFER, VALID_PNG_BUFFER } from './fixtures/media.ts';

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
  const generate = t.mock.method(adapter, 'generateVideo', async (req: Parameters<typeof adapter.generateVideo>[0]) => {
    checkReferenceReview(descriptor, provider, req.referenceImagePaths?.length ?? 0, req.references, req.referenceReview);
    return { outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }], model };
  });
  await executor.runNode(...ids, node.id, { referenceReviews: checked.referenceReviews });
  assert.equal(generate.mock.callCount(), 1);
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
      budgetUsd: 0, targets: [targets.find(item => item.model === model)!.token],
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
    await execute();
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
  const choice = { targets: [targets[0].token], budgetUsd: 1 };
  await production.status(service, 'a', choice);
  const grant = production.current('a')!;
  const reserve = (id = 'a') => production.reserve(service, id, 'c', [image], grant);
  await assert.rejects(reserve('b'), /changed/);
  const result = await Promise.allSettled([reserve(), reserve()]);
  const success = result.filter(r => r.status === 'fulfilled');
  assert.equal(success.length, 1);
  const lease = success[0].value;
  assert.equal(production.summary('a').active?.reservedUsd, 0.75);
  await assert.rejects(lease.dispatch(m, { ...p, apiKey: 'wrong' }, {}), /scope/);
  await assert.rejects(lease.dispatch(m, { ...p, apiKey: 'private-test-key' }, { hasInputs: true }), /scope/);
  lease.finish([]);
  await assert.rejects(reserve(), /budget/);
  await production.status(service, 'a', null);
  await assert.rejects(lease.check(), /changed/);
  userId = 'two';
  await assert.rejects(production.status(service, 'a', choice));
});
