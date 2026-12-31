import { inferProjectVisualStyle } from '../shared/v2/visual-style.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { compileCanvasAdultManifest, defaultAdultVideoConfig, type CanvasAdultReference } from '../shared/v2/canvas-adult.ts';
import { validateCanvasNodeInputs } from '../shared/node-validation.ts';
import { runCommand } from '../server/child-processes.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { createWorkflowProviderAdapter, ProviderService } from '../server/providers/store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { auditStore } from '../server/v2/llm-audit-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';

const prop: CanvasAdultReference = { id: 'prop', refId: 'prop', role: 'prop', source: 'v2_asset', label: 'Case' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const script = (text: string) => ['subject_definitions','summary','retention_analysis','detailed_description',
  'overall_soundscape','non_diegetic_music'].map(k => k + ':\n' + text).join('\n');

test('picture numbers follow connection and manual order, deduplicate by source and reject overflow', () => {
  const actor = { ...prop, role: 'character' as const, refId: 'a' };
  const scene = { ...prop, role: 'scene' as const, refId: 'c' };
  const pose = { ...prop, role: 'pose' as const, source: 'pose_image' as const };
  assert.equal(compileCanvasAdultManifest([], null, [scene], 'none')[0].refTag, '<Picture 1>');
  assert.deepEqual(compileCanvasAdultManifest([], null, [actor, { ...actor, refId: 'b' }, scene], 'none')
    .map(r => r.refId), ['a', 'b', 'c']);
  assert.deepEqual(compileCanvasAdultManifest([actor], scene, [prop, pose, prop], 'prev_last_frame')
    .map(r => [r.role, r.refTag]), [['character','<Picture 1>'], ['prop','<Picture 2>'],
      ['pose','<Picture 3>'], ['prev_last_frame','<Picture 4>']]);
  const tagged = { ...actor, source: 'upstream_image_node' as const, role: 'male' as const };
  assert.deepEqual(compileCanvasAdultManifest([actor], null, [prop, tagged], 'none').map(r => r.role), ['male', 'prop']);
  assert.deepEqual(compileCanvasAdultManifest([], null, [prop, tagged], 'none').map(r => r.role), ['prop']);
  const nine = Array.from({ length: 9 }, (_, i) => ({ ...prop, refId: String(i) }));
  assert.equal(compileCanvasAdultManifest([], scene, nine, 'none').length, 9);
  assert.throws(() => compileCanvasAdultManifest([], scene, nine, 'prev_last_frame'), /9/);
});

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-h3-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const config = settingsStore(dir).update({ openrouter: { apiKey: 'mock', sensitiveModel: 'mock-model' } });
  const { upsert, loras, assets } = labStore(dir);
  const lora = upsert({ fileName: 'sky.safetensors', rating: 'excellent', triggerWords: 'blue' });
  loras.save(lora.id, { ...lora, installStatus: 'installed' });
  writeFileSync(join(dir, 'case.png'), png);
  assets.save('prop', { id: 'prop', slotRole: 'prop', label: 'Case', fileName: 'case.png', storagePath: 'case.png',
    enabledByDefault: true, sortOrder: 0, mediaKind: 'image', mimeType: 'image/png', byteSize: png.length, createdAt: '' });
  return { dir, config, lora };
}

test('expand and translate audit bilingual scripts and send the ordered images', async t => {
  const { dir, lora } = setup(t);
  const en = script('Walk <Picture 1>');
  const zh = script('向前走 <Picture 1>');
  const bodies: string[] = [];
  const api = v2Routes(dir, async (_, init) => {
    bodies.push(String(init?.body));
    return Response.json({ choices: [{ message: { content: bodies.length === 2 ? zh : en } }] });
  });
  const post = async (name: string, body: object) => (await api.request('/canvas-adult/' + name,
    { method: 'POST', body: JSON.stringify(body) })).json();
  const result = await post('expand', { prompt: 'Walk', adultVideo: { loraId: lora.id, references: [prop] } });
  assert.equal(result.status, 'ok', JSON.stringify(result));
  assert.equal(result.ref2vaPromptZh, zh);
  assert.equal(result.ref2vaPromptEn, en);
  assert.ok(bodies[0].includes(png.toString('base64')));
  assert.match(bodies[0], /blue/);
  assert.equal(JSON.parse(bodies[0]).max_tokens, 4096);
  const translated = await post('translate', { textZh: zh });
  assert.equal(translated.ref2vaPromptEn, en);
  for (const id of [result.expandTraceId, result.translateTraceId, translated.traceId]) {
    assert.equal(auditStore(dir).get(id)?.status, 'ok');
  }
});

test('visual style inference respects overrides, medium cues and neutral projects', () => {
  for (const premise of ['动漫', 'Shinkai', 'anime', 'cel-shaded', '二次元']) {
    assert.equal(inferProjectVisualStyle({ premise }), 'anime_2d');
    assert.equal(inferProjectVisualStyle({ premise, project: { visualStyle: 'live_action' } }), 'live_action');
  }
  assert.equal(inferProjectVisualStyle({ premise: 'Walk' }), 'auto');
  assert.equal(inferProjectVisualStyle({ premise: 'watercolor watercolor 3D CG' }), 'watercolor');
});

test('single Ref2VA expansion and retranslation guard both prompt languages', async t => {
  const { dir, lora } = setup(t);
  const requests: string[] = [];
  const api = v2Routes(dir, async (_, init) => {
    requests.push(JSON.stringify(JSON.parse(String(init?.body)).messages.at(-1).content));
    const content = script(requests.length === 2 ? '电影级的真人实拍' : 'Cinematic live-action photorealistic real-life actors');
    return Response.json({ choices: [{ message: { content } }] });
  });
  const post = async (name: string, body: object) => (await api.request('/canvas-adult/' + name,
    { method: 'POST', body: JSON.stringify(body) })).json();
  const expanded = await post('expand', { prompt: 'anime', adultVideo: { loraId: lora.id, references: [prop] } });
  assert.match(requests[0], /USER DIRECTION.*2D-animated.*retention_analysis/);
  assert.match(expanded.ref2vaPromptZh, /2D 动漫/);
  const translated = await post('translate', { textZh: expanded.ref2vaPromptZh, visualStyle: 'anime_2d' });
  for (const prompt of [expanded.ref2vaPromptEn, translated.ref2vaPromptEn]) {
    assert.match(prompt, /2D-animated/);
    assert.doesNotMatch(prompt, /live-action|真人实拍|photorealistic|real-life actors/i);
  }
});

test('manual expansion reserves a numbered tail frame before the connected video exists', async t => {
  const { dir } = setup(t);
  const store = new ProjectStore(join(dir, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Test' });
  const ids = [project.id, canvas.id] as const;
  const { node: first } = await store.addNode(...ids, { type: 'video' });
  const { node: second } = await store.addNode(...ids, { type: 'video' });
  await store.connectNodes(...ids, { source: first.id, target: second.id });
  const payloads: string[] = [];
  const api = v2Routes(dir, async (_, init) => {
    payloads.push(String(init?.body));
    return Response.json({ choices: [{ message: { content: script('Walk') } }] });
  }, dir, undefined, store);
  for (const continuityMode of ['prev_last_frame', 'prev_last_frame_first']) {
    const start = payloads.length;
    const response = await api.request('/canvas-adult/expand', { method: 'POST', body: JSON.stringify({
      projectId: project.id, canvasId: canvas.id, nodeId: second.id, prompt: 'Walk',
      adultVideo: { references: [prop], continuityMode },
    }) });
    assert.equal(response.status, 200);
    assert.match(payloads[start], /<Picture 2> .*prev_last_frame/);
    assert.equal((await response.json()).manifest.at(-1).refTag, '<Picture 2>');
  }
});

test('native video jobs persist local takes and chain a real last frame without a cloud account', async t => {
  const { dir, config, lora } = setup(t);
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg) return t.skip('Requires FFmpeg');
  const clip = join(dir, 'clip.mp4');
  await runCommand(ffmpeg, ['-f','lavfi','-i','color=blue:s=64x64:d=1','-pix_fmt','yuv420p',clip]);
  const store = new ProjectStore(join(dir, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Test' });
  const ids = [project.id, canvas.id] as const;
  const forms: FormData[] = [];
  const controller = new AbortController();
  let interrupted = false;
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/interrupt') { interrupted = true; return Response.json({}); }
    if (path === '/api/ref2va') return Response.json({ origin: config.localH3.comfyUrl, capabilities: { fl2va: true } });
    if (path.endsWith('/result.mp4')) return new Response(new Uint8Array(readFileSync(clip)));
    const job = { id: path.split('/').at(-1), prompt_id: 'mock' };
    if (init?.body instanceof FormData) {
      forms.push(init.body);
      if (forms.length === 4) setTimeout(() => controller.abort(), 100);
      return Response.json({ ...job, progressPercent: 30 }, { status: 202 });
    }
    return Response.json({ ...job, url: path + '/result.mp4' });
  };
  const service = new ProviderService(join(dir, 'config.json'));
  const executor = new WorkflowExecutor(store, createWorkflowProviderAdapter(service), {}, undefined, undefined, { dir, send });
  const input = await store.saveAssetBuffer(project.id, { filename: 'input.png', kind: 'image', buffer: png });
  const { node: image } = await store.addNode(...ids, { type: 'image', data: { inputAssets: [input] } });
  const adultVideo = { ...defaultAdultVideoConfig(), references: [prop], loraId: lora.id,
    ref2vaPromptEn: script('Walk <Picture 1> <Picture 2>') };
  const { node: video } = await store.addNode(...ids, { type: 'video', data: { contentRating: 'adult', adultVideo } });
  const { node: next } = await store.addNode(...ids, { type: 'video', data: { contentRating: 'adult',
    adultVideo: { ...adultVideo, continuityMode: 'prev_last_frame_first' } } });
  await store.connectNodes(...ids, { source: image.id, target: video.id });
  await store.connectNodes(...ids, { source: video.id, target: next.id });
  for (const [node, mode] of [[video, 'ref2va'], [next, 'fl2va']] as const) {
    const result = await executor.runNode(...ids, node.id);
    assert.equal(result.node.data.status, 'completed');
    const data = (await store.getCanvas(...ids)).nodes.find(n => n.id === node.id)!.data;
    const take = data.takeHistory![data.activeTakeIndex!];
    assert.equal(take.costUsd, 0);
    assert.equal(take.providerId, 'local-minimax-h3');
    assert.equal(take.modelId, 'local/minimax-h3-' + mode);
    assert.equal(take.durationSec, 8);
    assert.match(take.outputAssets![0].relativePath, /^assets\/videos\//);
    assert.deepEqual(readFileSync(join(project.rootDir, take.outputAssets![0].relativePath)), readFileSync(clip));
  }
  assert.equal(forms[0].get('prompt_provider'), 'none');
  assert.deepEqual(JSON.parse(String(forms[0].get('loras'))), [{ name: lora.fileName, strength: 0.8 }]);
  assert.equal(forms[0].get('prompt'), adultVideo.ref2vaPromptEn);
  assert.equal(JSON.parse(String(forms[0].get('references_json'))).references.length, 2);
  assert.equal(forms[1].get('mode'), 'fl2va');
  assert.doesNotMatch(String(forms[1].get('prompt')), /Picture|subject_definitions/);
  assert.equal(JSON.parse(String(forms[1].get('references_json'))).references.length, 1);
  assert.ok((forms[1].get('ref-0.jpg') as File).size > 0);
  await store.updateNode(...ids, next.id, { data: { adultVideo: {
    ...adultVideo, visualStyle: 'anime_2d', ref2vaPromptEn: script('Cinematic live-action Walk <Picture 1>'), continuityMode: 'prev_last_frame',
  } } });
  const soft = await executor.runNode(...ids, next.id);
  assert.equal(soft.node.data.takeHistory?.length, 2);
  assert.equal(soft.node.data.activeTakeIndex, 1);
  assert.match(String(forms[2].get('prompt')), /<Picture 2> attribute_transfer/);
  assert.match(String(forms[2].get('prompt')), /2D-animated/);
  assert.doesNotMatch(String(forms[2].get('prompt')), /live-action/i);
  assert.ok((forms[2].get('ref-1.jpg') as File).size > 0);
  await assert.rejects(executor.runNode(...ids, video.id, { signal: controller.signal }));
  assert.ok(interrupted);
  const { node: normal } = await store.addNode(...ids, { type: 'video', data: { mode: 'text-to-video' } });
  const issue = validateCanvasNodeInputs(canvas, normal);
  assert.ok(issue);
  assert.deepEqual(validateCanvasNodeInputs(canvas, { ...normal, data: { ...normal.data, contentRating: 'normal' } }), issue);
  await assert.rejects(executor.runNode(...ids, normal.id));
  assert.equal(forms.length, 4);
});
