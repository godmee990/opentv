import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionReceipt, renderReceiptKey } from '../server/workflows/execution-guard.ts';
import { reviewRun } from '../server/workflows/run-review.ts';
import { flReview } from '../server/providers/fl-lora.ts';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { mockPod, workflow } from './fixtures/fl-lora.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';
import { catalog, recordInstall, syncFiles } from '../server/lora-library.ts';
import { readCard } from '../server/lora-source.ts';
import { slotFor, turbo, flTurbo } from '../shared/lora.ts';

test('reviewed FL2VA applies ordered weights to text and frames and rejects changed requests', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fl-'));
  const fixture = manageOpenDesignFixture(t, root);
  const path = join(root, 'workflow.json');
  await writeFile(path, workflow);
  fixture.setEnvironment({ HOME: root, USERPROFILE: root, TMP: root, TEMP: root, OPENTV_HOME: root,
    OPENTV_TELEMETRY: '0', OPENTV_PROJECTS_DIR: root, OPENTV_LOCAL_H3_WORKFLOW: path });
  const configPath = join(root, 'config.json');
  const server = await createServer({ projectsDir: root, configPath, enableWatcher: false,
    templatesPath: join(root, 'templates.json'), writeRuntimeState: false });
  fixture.trackStudio(server);
  const providerId = 'local-minimax-h3';
  const model = 'local/minimax-h3-fl2va';
  await server.providers.upsertProvider({ id: providerId, kind: 'local-video', name: 'mock', enabled: true,
    baseUrl: 'https://test-8188.proxy.runpod.net', notes: 'engine=comfyui' });
  const pod = { pod: 'test', volume: 'disk', login: 'test-user', identity: join(root, 'key'), projectsRoot: root };
  await writeFile(join(root, 'lora-runpod.json'), JSON.stringify(pod));
  const names = ['[Sky] Blue + (HD)! v1.2.safetensors', 'second.safetensors'];
  const graphs = mockPod(t, names);
  const files = names.map((name, i) => ({ ...readCard(''), compatible: true, path: name, model: '1', version: '2',
    id: String(i).repeat(64), sha256: String(i + 2).repeat(64), revision: 'c'.repeat(40), size: 42 }));
  syncFiles(root, files);
  for (const file of files) recordInstall(root, 'test/disk', file, file.path);
  const stack = catalog(root, 'test/disk').files.map((file, i) => ({ ...slotFor(file), strength: i ? -0.25 : 0.75 }));
  const { model: descriptor, provider } = await server.providers.resolveModel(model, 'video', providerId);
  const seed = 42;
  const { project, canvas } = await server.store.createProject({ name: 'Lake' });
  const ids = [project.id, canvas.id] as const;
  await server.store.addNode(...ids, { type: 'script', id: 'board', data: {
    scriptShots: [{ id: 'shot', index: 1, title: 'Lake', durationSec: 3, scene: 'Mist', visualPrompt: 'Sky' }],
  } });
  await server.store.addNode(...ids, { type: 'video', id: 'clip', data: {
    providerId, model, mode: 'text-to-video', videoTreatment: 'normal', prompt: 'Lake', loras: stack, seed,
  } });
  await server.store.connectNodes(...ids, { source: 'board', target: 'clip' });
  const current = await server.store.getCanvas(...ids);
  const review = await reviewRun(server.store, ...ids, { nodeIds: ['clip'] }, current.revision!, [descriptor], () => true, server.providers);
  assert.match(review.rows[0].h3!.prompt, /Mist/);
  assert.equal(review.rows[0].h3!.pending, false);
  const prompt = 'Lake';
  const lora = { stack, prompt, seed };
  for (const changed of [{ baseUrl: 'https://other-8188.proxy.runpod.net' }, { notes: 'engine=freevideo' }, { enabled: false }]) {
    await assert.rejects(flReview(configPath, descriptor, { ...provider, ...changed }, { loras: stack, mode: 'text-to-video', seed }));
  }
  for (const [i, mode] of ['text-to-video', 'image-to-video', 'first-last-frame'].entries()) {
    const referenceReview = await flReview(configPath, descriptor, provider, { loras: stack, mode, seed });
    if (!i) {
      for (const mode of [undefined, '', ' ']) {
        assert.equal(renderReceiptKey('same', { model, mode, loras: stack, seed }, undefined, referenceReview.binding),
          renderReceiptKey('same', { model, mode: 'text-to-video', loras: stack, seed }, undefined, referenceReview.binding));
        assert.deepEqual(await flReview(configPath, descriptor, provider, { loras: stack, mode, seed }), referenceReview);
      }
    }
    const receipt = (settings = stack, value = seed, target = referenceReview.binding) =>
      new ExecutionReceipt(root, 'canvas', 'video', renderReceiptKey('same', { model, mode, loras: settings, seed: value }, undefined, target));
    const original = receipt();
    await original.claim('job-verified');
    await original.finish();
    await assert.rejects(receipt().check(), /already completed/);
    await receipt(stack.slice().reverse()).check();
    await receipt([{ ...stack[0], strength: 1 }, stack[1]]).check();
    await receipt(stack, 0).check();
    await receipt(stack, seed, 'other').check();
    const request = { providerId, model, mode: i ? mode : undefined, referenceReview, prompt, lora, extraParams: { seed },
      image: i ? VALID_PNG_BUFFER : undefined, lastImage: i === 2 ? VALID_PNG_BUFFER : undefined };
    await assert.rejects(server.providers.generateVideo(request), /mock stop/);
    const graph = graphs[i];
    assert.equal(graph.noise.inputs.noise_seed, seed);
    assert.equal(graph.video.inputs.prompt, prompt);
    assert.equal(!!graph.video.inputs.first_frame, i > 0);
    assert.equal(!!graph.video.inputs.last_frame, i === 2);
    assert.deepEqual(graph.shift.inputs.model, ['turbo', 0]);
    assert.deepEqual(graph.turbo.inputs, { lora_name: flTurbo, strength_model: 1, model: [String(i + 2), 0] });
    assert.deepEqual(graph[i + 2].inputs, { model: [String(i + 1), 0], lora_name: names[1], strength_model: -0.25 });
    assert.deepEqual(graph[i + 1].inputs, { model: ['base', 0], lora_name: names[0], strength_model: 0.75 });
    for (const override of [{ referenceReview: undefined }, { extraParams: { seed: 0 } },
      { lora: { ...lora, comparison: { arm: 'A' as const, id: 'pair' } } },
      { lora: { ...lora, stack: stack.slice().reverse() } },
      ...[{ strength: 2 }, { sha256: 'e'.repeat(64) }, { name: names[1] }, { name: turbo }, { name: flTurbo }].map(patch =>
        ({ lora: { ...lora, stack: [{ ...stack[0], ...patch }, stack[1]] } }))]) {
      await assert.rejects(server.providers.generateVideo({ ...request, ...override }));
    }
    await writeFile(path, workflow.replace('{', '{"unused":{"class_type":"LoadImage","inputs":{"image":"unused"}},'));
    await assert.rejects(server.providers.generateVideo(request), /locked Turbo/);
    await writeFile(path, workflow.replace(flTurbo, turbo));
    await assert.rejects(server.providers.generateVideo(request), /locked Turbo/);
    await writeFile(path, workflow);
    assert.equal(graphs.length, i + 1);
  }
});
