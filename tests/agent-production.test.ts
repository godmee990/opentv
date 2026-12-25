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
