import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { VALID_PNG_BUFFER, VALID_MP4_BUFFER } from './fixtures/media.ts';

test('Ref2VA binds upload and linked mentions in submission order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ref-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Sky' });
  const ids = [project.id, canvas.id, 'video'] as const;
  const image = await store.saveAssetBuffer(project.id, { filename: 'sky.png', kind: 'image', buffer: VALID_PNG_BUFFER });
  const tree = await store.saveAssetBuffer(project.id, { filename: 'tree.png', kind: 'image', buffer: VALID_PNG_BUFFER });
  await store.addNode(project.id, canvas.id, { type: 'image', id: 'tree', data: {
    label: 'Forest', status: 'completed', outputAssets: [tree],
  } });
  await store.addNode(project.id, canvas.id, { type: 'video', id: 'video', data: {
    model: 'local/minimax-h3-ref2va', providerId: 'local-minimax-h3', mode: 'reference-to-video', videoTreatment: 'normal',
    prompt: 'Forest @[Forest] under @[sky.png] beside @[tree.png]', inputAssets: [{ ...image, role: 'reference' }],
    h3ImageOrder: ['asset:' + image.id, 'node:tree'],
  } });
  await store.connectNodes(project.id, canvas.id, { source: 'tree', target: 'video', targetHandle: 'ref_image' });
  const unexpected = async (): Promise<never> => { throw Error('Unexpected generation'); };
  const prompts: string[] = [];
  const executor = new WorkflowExecutor(store, { generateImage: unexpected, generateText: unexpected, decideWriting: unexpected,
    generateAudio: unexpected, async generateVideo(input) {
      prompts.push(input.prompt);
      return { model: input.model!, outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
    } });
  await executor.runNode(...ids);
  assert.equal(prompts[0], 'Forest <Picture 2> under <Picture 1> beside <Picture 2>');
  await store.updateNode(...ids, { data: { h3ImageOrder: ['node:tree', 'asset:' + image.id],
    h3ReferenceRoles: { 'node:tree': 'character', ['asset:' + image.id]: 'character' },
    prompt: '@[sky.png] and @[Forest] <Picture 1>' } });
  await executor.runNode(...ids);
  assert.match(prompts[1], /<Picture 1>, <Picture 2>.*same scene/);
  assert.ok(prompts[1].endsWith('<Picture 2> and <Picture 1> <Picture 1>'));
  await store.updateNode(...ids, { data: { h3ReferenceRoles: { 'node:tree': 'scene' }, prompt: '@[Image 1]' } });
  await executor.runNode(...ids);
  assert.match(prompts[2], /<Picture 1> guides the setting/);
  assert.ok(prompts[2].endsWith('<Picture 1>'));
  await store.updateNode(project.id, canvas.id, 'tree', { data: { label: 'sky.png' } });
  await store.updateNode(...ids, { data: { prompt: '@[sky.png #1]' } });
  await executor.runNode(...ids);
  assert.ok(prompts[3].endsWith('<Picture 1>'));
  for (const prompt of ['@[sky.png]', '@[Forest]', '<Picture 3>']) {
    await store.updateNode(...ids, { data: { prompt } });
    await assert.rejects(executor.runNode(...ids), /(?:Ambiguous|Missing) H3 reference/);
  }
  assert.equal(prompts.length, 4);
});
