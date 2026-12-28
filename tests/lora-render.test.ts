import { reviewRun } from '../server/workflows/run-review.ts';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { generateRef2va } from '../server/providers/local-ref2va.ts';
import { activeStack, loraPrompt, type LoraRender, type LoraSlot } from '../shared/lora.ts';
import { independentScope, independentStoryboard } from '../shared/independent-storyboard.ts';
import { storyboardDirections, storyboardPlan } from '../shared/storyboard-plan.ts';
import type { CanvasDocument } from '../shared/types.ts';
import { VALID_PNG_BUFFER, VALID_MP4_BUFFER } from './fixtures/media.ts';

const slot: LoraSlot = { id: 'a'.repeat(64), revision: 'b'.repeat(40), sha256: 'c'.repeat(64), name: '[Sky] Blue + (HD)! v1.2.safetensors',
  triggers: ['Blue', 'Cloud'], strength: 0.75, insert: true, enabled: true };
const seed = 314;
const prompt = 'Blue, Cloud';

test('multipart binds digest, strength and arm while keeping the same prompt and seed', async () => {
  const ids: string[] = [];
  const bodies: FormData[] = [];
  const request: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/ref2va')) return Response.json({ digestReview: true, origin: 'https://mock.invalid' });
    if (String(url).endsWith('.mp4')) return new Response('clip', { headers: { 'Content-Type': 'video/mp4' } });
    ids.push(String(url));
    bodies.push(init!.body as FormData);
    return Response.json({ id: String(url).split('/').at(-1), prompt_id: 'fixture' });
  };
  const run = (arm: 'A' | 'B', strength = 0.75) => generateRef2va({ baseUrl: 'https://mock.invalid', prompt, seed,
    model: 'local/minimax-h3-ref2va', referenceImages: [VALID_PNG_BUFFER],
    lora: { prompt, seed, stack: [{ ...slot, strength }], comparison: { id: 'test', arm } } }, request);
  await assert.rejects(generateRef2va({ baseUrl: 'https://mock.invalid', prompt, seed,
    model: 'local/minimax-h3-ref2va', referenceImages: [VALID_PNG_BUFFER], lora: { prompt, seed, stack: [slot] } },
    async () => Response.json({ origin: 'https://mock.invalid' })), /digest review/);
  await run('A');
  await run('B');
  await run('B');
  await run('B', 0.5);
  assert.equal(ids[1], ids[2]);
  assert.equal(new Set(ids).size, 3);
  assert.equal(bodies[0].get('loras'), '[]');
  assert.equal(bodies[0].get('prompt'), bodies[1].get('prompt'));
  assert.equal(bodies[0].get('settings'), bodies[1].get('settings'));
  assert.equal(JSON.parse(String(bodies[0].get('settings'))).seed, seed);
  const { name, strength, sha256, id, revision } = slot;
  assert.deepEqual(JSON.parse(String(bodies[1].get('loras'))), [{ name, strength, sha256, id, revision }]);
  assert.equal(loraPrompt('Blue', [slot]), prompt);
  assert.throws(() => activeStack([{ ...slot, strength: Infinity }]));
});

for (const storyboard of [false, true]) test('storyboard=' + storyboard + ' A/B saves an unfinished pair, retries B only and selects a result without a writer call', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lora-pair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Sky' });
  const ids = [project.id, canvas.id, 'video'] as const;
  const image = await store.saveAssetBuffer(project.id, { filename: 'sky.png', kind: 'image', buffer: VALID_PNG_BUFFER });
  const prior = await store.saveAssetBuffer(project.id, { filename: 'prior.mp4', kind: 'video', buffer: VALID_MP4_BUFFER });
  await store.addNode(project.id, canvas.id, { type: 'video', id: 'video', data: {
    model: 'local/minimax-h3-ref2va', providerId: 'local-minimax-h3', mode: 'reference-to-video', videoTreatment: 'normal',
    inputAssets: [{ ...image, role: 'reference' }], outputAssets: [prior], prompt: 'Blue', loras: [slot], seed, durationSec: 3,
  } });
  if (storyboard) {
    await writeFile(join(root, '.director-h3.json'), JSON.stringify({ revision: 1, profiles: { normal: { summary: 'Sunrise' }, sensitive: {} } }));
    await store.addNode(project.id, canvas.id, { type: 'script', id: 'board', data: {
      scriptShots: [{ id: 'shot', index: 1, title: 'Lake', durationSec: 3, scene: 'Mist', visualPrompt: 'Sky' }],
    } });
    await store.connectNodes(project.id, canvas.id, { source: 'board', target: 'video' });
  }
  const calls: LoraRender[] = [];
  const unexpected = async (): Promise<never> => { throw Error('Unexpected generation'); };
  const executor = new WorkflowExecutor(store, { generateImage: unexpected, generateText: unexpected, decideWriting: unexpected,
    generateAudio: unexpected, async generateVideo(input) {
      assert.equal(input.seed, seed);
      if (storyboard) {
        assert.match(input.prompt, /Sunrise/);
        assert.match(input.prompt, /Cloud/);
        assert.equal(input.prompt, input.lora?.prompt);
      } else assert.equal(input.prompt, prompt);
      assert.equal(input.durationSec, 3);
      calls.push(input.lora!);
      if (calls.length === 2) throw Error('test interruption');
      return { model: input.model!, outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
    } });
  const run = () => executor.runNode(...ids, { loraCompare: 3, referenceReviews: new Map([['video', {
    protocol: 'h3-companion', host: 'mock.invalid', channel: 'local', binding: 'test', images: 1, videos: 0, audio: 0,
  }]]) });
  await assert.rejects(executor.runNode(...ids, { loraCompare: 3 }));
  await assert.rejects(run(), /test interruption/);
  const { node } = await run();
  assert.deepEqual(calls.map(c => c.comparison?.arm), ['A', 'B', 'B']);
  assert.equal(node.data.outputAssets?.[0].id, prior.id);
  const takes = node.data.takeHistory!;
  assert.equal(takes.length, 2);
  if (storyboard) assert.deepEqual(takes.map(take => take.prompt), [calls[0].prompt, calls[2].prompt]);
  assert.equal(takes[0].lora?.comparison?.id, takes[1].lora?.comparison?.id);
  const a = await store.resolveAssetAbsolutePath(project.id, takes[0].outputAssets![0].relativePath);
  await writeFile(a, 'changed');
  await assert.rejects(run(), /missing or changed/);
  assert.equal(calls.length, 3);
  await assert.rejects(executor.selectNodeTake(...ids, 0), /missing or changed/);
  await writeFile(a, VALID_MP4_BUFFER);
  const selected = await executor.selectNodeTake(...ids, 1);
  assert.equal(selected.node.data.outputAssets?.[0].id, takes[1].outputAssets?.[0].id);
});

test('changing one strength invalidates only that shot and the edit', () => {
  const canvas = { nodes: [{ id: 'script', type: 'script', position: { x: 0, y: 0 }, data: {
    inputAssets: [{ kind: 'image', relativePath: 'sky.png' }], scriptShots: ['a', 'b'].map(id => ({
      id, title: id, durationSec: 2, scene: 'Sky', visualPrompt: 'Blue', camera: 'Pan',
    })),
  } }], edges: [] } as unknown as CanvasDocument;
  const group = independentStoryboard(canvas, 'script');
  for (const video of group.canvas.nodes.filter(n => n.type === 'video')) {
    const plan = storyboardPlan(group.canvas, video)!;
    const directions = storyboardDirections(plan.segments[0], plan.manifest, true);
    Object.assign(video.data, { loras: [slot], seed, status: 'completed', activeTakeIndex: 0, outputAssets: [{ kind: 'video' }],
      takeHistory: [{ durationSec: 2, prompt: directions, lora: { stack: [slot], prompt, seed } }] });
  }
  assert.deepEqual(independentScope(group), [group.editorId]);
  group.canvas.nodes.find(n => n.id === group.videoIds[1])!.data.loras = [{ ...slot, strength: 1 }];
  assert.deepEqual(independentScope(group), [group.videoIds[1], group.editorId]);
});

test('two-character Ref2VA LoRA review requires an explicit companion and preserves image order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fl-'));
  const fixture = manageOpenDesignFixture(t, root);
  fixture.setEnvironment({ HOME: root, USERPROFILE: root, TMP: root, TEMP: root, OPENTV_HOME: root,
    OPENTV_TELEMETRY: '0', OPENTV_PROJECTS_DIR: root });
  const configPath = join(root, 'config.json');
  const server = await createServer({ projectsDir: root, configPath, enableWatcher: false,
    templatesPath: join(root, 'templates.json'), writeRuntimeState: false });
  fixture.trackStudio(server);
  const providerId = 'local-minimax-h3';
  const model = 'local/minimax-h3-ref2va';
  const save = (notes: string) => server.providers.upsertProvider({ id: providerId, kind: 'local-video', name: 'mock', enabled: true,
    baseUrl: 'https://test-8188.proxy.runpod.net', notes });
  await save('engine=comfyui');
  const { model: descriptor } = await server.providers.resolveModel(model, 'video', providerId);
  const { store } = server;
  const { project, canvas } = await store.createProject({ name: 'Sky' });
  const ids = [project.id, canvas.id] as const;
  const inputAssets = [];
  for (const filename of ['one.png', 'two.png']) {
    inputAssets.push(await store.saveAssetBuffer(project.id, { filename, kind: 'image', buffer: VALID_PNG_BUFFER, role: 'reference' }));
  }
  const keys = inputAssets.map(asset => 'asset:' + asset.id);
  const { canvas: current } = await store.addNode(...ids, { type: 'video', id: 'clip', data: {
    providerId, model, mode: 'reference-to-video', videoTreatment: 'normal', prompt: 'Sky', loras: [slot], seed,
    durationSec: 3, resolution: '480p', inputAssets, h3ImageOrder: keys, h3ReferenceRoles: Object.fromEntries(keys.map(k => [k, 'character'])),
  } });
  const review = () => reviewRun(store, ...ids, { nodeIds: ['clip'] }, current.revision!, [descriptor], () => true, server.providers);
  await assert.rejects(review(), { code: 'h3_ref2va_config' });
  const catalogs = t.mock.method(server.providers, 'listModelsWithWarnings');
  const response = await server.app.request('/api/projects/' + project.id + '/canvases/' + canvas.id + '/run-review', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeIds: ['clip'], expectedRevision: current.revision }),
  });
  assert.equal(response.status, 400);
  const failure = await response.json();
  assert.equal(failure.code, 'node_validation_error');
  assert.equal(failure.reason, 'h3_ref2va_config');
  assert.equal(catalogs.mock.calls[0].arguments[0]?.providerId, providerId);
  await save('engine=freevideo;ref2va=companion');
  await assert.rejects(review(), { code: 'h3_ref2va_config' });
  await save('engine=comfyui;ref2va=companion');
  const [row] = (await review()).rows;
  assert.equal(row.state, 'confirm');
  assert.equal(row.references?.protocol, 'h3-companion');
  assert.equal(row.references?.images, 2);
  assert.equal(row.h3?.pending, false);
  assert.deepEqual(row.h3?.inputs.map(item => [item.tag, item.role]), [['<Picture 1>', 'character'], ['<Picture 2>', 'character']]);
  assert.equal(row.h3?.loras[0].strength, 0.75);
});
