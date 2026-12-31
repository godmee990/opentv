import { resolveRecommendedLoraStrength } from '../shared/v2/visual-style.ts';
import { projectQuality, outputSize } from '../shared/v2/quality.ts';
import { directorWriter, newShot } from '../server/v2/director-writer.ts';
import { getDirectorBranches } from '../shared/canvas-graph.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { defaultAdultDirectorConfig, type CanvasAdultReference } from '../shared/v2/canvas-adult.ts';
import { syncAdultScript } from '../shared/v2/canvas-adult-script.ts';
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

test('anime overrides card and writer strengths only when resolved', async t => {
  assert.equal(resolveRecommendedLoraStrength('anime_2d', 1), 0.35);
  assert.equal(resolveRecommendedLoraStrength('live_action'), 0.8);
  assert.equal(resolveRecommendedLoraStrength('3d_cg', 0.9), 0.9);
  const { dir, lora } = setup(t);
  const writer = directorWriter(dir, async () => Response.json({ choices: [{ message: { content: JSON.stringify({
    storyBible: {}, shots: ['setup', 'warmup'].map((phase, i) => ({ phase, title: phase, loraId: lora.id,
      shotScript: 'Walk', durationSec: 5, loraStrength: i ? 0.9 : undefined })),
  }) } }] }));
  for (const visualStyle of ['anime_2d', 'auto', 'live_action'] as const) {
    const { shots } = await writer.plan({ sessionId: 'test', selectedAssetIds: [] },
      { ...defaultAdultDirectorConfig().storyBible, visualStyle, premise: visualStyle === 'anime_2d' ? 'Walk' : 'Anime walk' }, 'fast');
    assert.deepEqual(shots.map(s => s.loraStrength), visualStyle === 'live_action' ? [lora.defaultStrength, 0.9] : [0.35, 0.35]);
  }
});

test('adult plan, edit, expand and render a mixed canvas in dependency order', async t => {
  const { dir, config, lora } = setup(t);
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  const clip = join(dir, 'clip.mp4');
  const store = new ProjectStore(join(dir, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Test', aspectRatio: '9:16' });
  await store.updateProject(project.id, { entities: ['陆远', '林舒'].map(name => ({
    id: name, kind: 'character', name, description: 'Traveler', visualPrompt: 'anime style',
  })) });
  const ids = [project.id, canvas.id] as const;
  const forms: FormData[] = [];
  const payloads: string[] = [];
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/chat/completions')) {
      payloads.push(JSON.parse(String(init?.body)).messages.at(-1).content);
      const response = payloads.length === 1 ? { storyBible: { lightingStyle: 'dusk' }, shots:
        ['setup', 'warmup'].map(phase => ({ title: phase, phase, durationSec: 5, loraId: lora.id,
          shotScript: 'Walk', transitionNote: 'turn left' })) } :
        { ref2vaPromptEn: script('Cinematic live-action Walk <Picture 1>'), ref2vaPromptZh: script('真人实拍') };
      return Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] });
    }
    if (path === '/api/ref2va') return Response.json({ origin: config.localH3.comfyUrl, capabilities: { fl2va: true } });
    if (path.endsWith('/result.mp4')) return new Response(new Uint8Array(readFileSync(clip)));
    const job = { id: path.split('/').at(-1), prompt_id: 'mock' };
    if (init?.body instanceof FormData) {
      forms.push(init.body);
      return Response.json({ ...job, progressPercent: 30 }, { status: 202 });
    }
    return Response.json({ ...job, url: path + '/result.mp4' });
  };
  const service = new ProviderService(join(dir, 'config.json'));
  const executor = new WorkflowExecutor(store, createWorkflowProviderAdapter(service), {}, undefined, undefined, { dir, send });
  const input = await store.saveAssetBuffer(project.id, { filename: 'input.png', kind: 'image', buffer: png });
  const { node: image } = await store.addNode(...ids, { type: 'image', data: { status: 'completed', outputAssets: [input] } });
  const { node: normal } = await store.addNode(...ids, { type: 'text', data: { prompt: 'Normal' } });
  const { node: director } = await store.addNode(...ids, { type: 'director', data: { contentRating: 'adult',
    prompt: 'Walk', selectedEntityIds: [], adultDirector: { ...defaultAdultDirectorConfig(), references: [prop] } } });
  await store.connectNodes(...ids, { source: image.id, target: director.id });
  const plan = await executor.runNode(...ids, director.id);
  assert.equal(plan.node.data.status, 'completed', plan.node.data.errorMessage);
  assert.deepEqual(plan.canvas.nodes.find(n => n.id === normal.id), normal);
  assert.match(payloads[0], /<Picture 2>/);
  const context = JSON.parse(payloads[0]);
  assert.deepEqual(context.projectContext.entities.map((e: { name: string }) => e.name), ['陆远', '林舒']);
  assert.equal(context.manifest[0].role, 'character');
  assert.match(plan.node.data.adultDirector!.storyBible.castNotes, /陆远/);
  assert.match(plan.node.data.adultDirector!.storyBible.castNotes, /林舒/);
  assert.equal(plan.node.data.adultDirector!.qualityPreset, 'portrait_fast');
  const scriptNode = plan.canvas.nodes.find(n => n.type === 'script')!;
  const shots = scriptNode.data.scriptShots!;
  const [a, b] = shots.map(s => s.videoNodeId!);
  assert.deepEqual(shots.map(s => s.loraStrength), [0.35, 0.35]);
  const linked = structuredClone(plan.canvas);
  const first = linked.nodes.find(n => n.id === a)!;
  const second = linked.nodes.find(n => n.id === b)!;
  assert.equal(first.data.adultVideo!.loraStrength, 0.35);
  first.data.adultVideo!.loraStrength = 0.55;
  second.data.status = 'running';
  const manual = syncAdultScript(linked, scriptNode, shots, { refresh: true });
  assert.equal(manual.nodes.find(n => n.id === a)!.data.adultVideo!.loraStrength, 0.55);
  first.data.adultVideo!.loraStrength = 0.35;
  const live = structuredClone(scriptNode);
  live.data.adultDirector!.visualStyle = 'live_action';
  const switched = syncAdultScript(linked, live, shots);
  assert.equal(switched.nodes.find(n => n.id === a)!.data.adultVideo!.loraStrength, 0.8);
  assert.deepEqual(switched.nodes.find(n => n.id === b), second);
  const restored = switched.nodes.find(n => n.id === live.id)!;
  const anime = structuredClone(restored);
  anime.data.adultDirector!.visualStyle = 'anime_2d';
  const back = syncAdultScript({ ...linked, ...switched }, anime, restored.data.scriptShots);
  assert.equal(back.nodes.find(n => n.id === a)!.data.adultVideo!.loraStrength, 0.35);
  assert.equal(plan.canvas.nodes.filter(n => n.type === 'video').length, 2);
  assert.ok(plan.canvas.edges.some(e => e.source === a && e.target === b));
  const other = labStore(dir).upsert({ fileName: 'moon.safetensors', rating: 'good' });
  labStore(dir).loras.save(other.id, { ...other, installStatus: 'installed' });
  const edited = structuredClone(scriptNode);
  Object.assign(edited.data.scriptShots![1], { loraId: other.id, continuityMode: 'prev_last_frame_first' });
  const appended = structuredClone(edited);
  appended.data.scriptShots!.push({ ...shots[1], id: 'third', index: 3, videoNodeId: undefined, continuityMode: 'prev_last_frame' });
  const repaired = syncAdultScript({ ...plan.canvas, edges: plan.canvas.edges.filter(e => e.target !== b) }, appended, shots);
  const third = repaired.nodes.find(n => n.id === scriptNode.id)!.data.scriptShots![2].videoNodeId;
  assert.equal(repaired.nodes.filter(n => n.type === 'video').length, 3);
  for (const [source, target] of [[scriptNode.id, b], [a, b], [b, third]]) {
    assert.equal(repaired.edges.filter(e => e.source === source && e.target === target).length, 1);
  }
  const independent = structuredClone(edited);
  independent.data.scriptShots![1].continuityMode = 'none';
  const disconnected = syncAdultScript(plan.canvas, independent, shots);
  assert.ok(!disconnected.edges.some(e => e.source === a && e.target === b));
  const reversed = structuredClone(edited);
  reversed.data.scriptShots!.reverse();
  reversed.data.scriptShots![1].continuityMode = 'prev_last_frame';
  const reordered = syncAdultScript(plan.canvas, reversed, shots);
  assert.ok(reordered.edges.some(e => e.source === b && e.target === a));
  assert.ok(!reordered.edges.some(e => e.source === a && e.target === b));
  const graph = syncAdultScript({ ...plan.canvas, ...disconnected }, edited, independent.data.scriptShots);
  assert.equal(graph.edges.filter(e => e.source === a && e.target === b).length, 1);
  assert.equal(graph.nodes.find(n => n.id === b)?.data.adultVideo?.loraId, other.id);
  await store.updateCanvas(...ids, graph);
  const api = v2Routes(dir, send, dir, undefined, store);
  const result = await api.request('/canvas-adult/expand-script', { method: 'POST',
    body: JSON.stringify({ projectId: project.id, canvasId: canvas.id, scriptNodeId: scriptNode.id }) });
  assert.equal(result.status, 200, await result.text());
  assert.match(payloads[2], /<Picture 3>/);
  assert.match(payloads[2], /dusk/);
  for (const payload of payloads) assert.match(JSON.parse(payload)['USER DIRECTION'], /2D-animated/);
  assert.equal(plan.node.data.adultDirector?.storyBible.visualStyle, 'anime_2d');
  assert.match(payloads[2], /anime style/);
  assert.match(payloads[2], /turn left/);
  const saved = await store.getCanvas(...ids);
  for (const shot of saved.nodes.find(n => n.id === scriptNode.id)!.data.scriptShots!) {
    const video = saved.nodes.find(n => n.id === shot.videoNodeId)!.data.adultVideo!;
    assert.equal(video.expandTraceId, shot.expandTraceId);
    assert.equal(video.visualStyle, 'anime_2d');
    assert.equal(shot.visualStyle, 'anime_2d');
    assert.match(video.ref2vaPromptEn, /2D-animated/);
    assert.match(video.ref2vaPromptZh, /2D 动漫/);
    assert.doesNotMatch(video.ref2vaPromptEn + video.ref2vaPromptZh, /live-action|真人实拍/i);
    assert.equal(auditStore(dir).get(shot.expandTraceId!)?.status, 'ok');
  }
  const current = getDirectorBranches(saved.nodes, saved.edges)!.current;
  assert.deepEqual(current, new Set([a, b, saved.nodes.find(n => n.type === 'editor')!.id]));
  await t.test('FFmpeg extracts the locked frame and stitches both clips', async sub => {
    if (!ffmpeg || !ffprobe) return sub.skip('Requires FFmpeg and FFprobe');
    await runCommand(ffmpeg, ['-f','lavfi','-i','color=blue:s=64x64:d=1','-pix_fmt','yuv420p',clip]);
    const run = await executor.runWorkflow(...ids, { all: true });
    const editor = run.canvas.nodes.find(n => n.type === 'editor')!;
    assert.equal(editor.data.status, 'completed', JSON.stringify(run.canvas.nodes.map(n => [n.type,n.data.errorMessage])));
    assert.ok(editor.data.outputAssets?.[0].relativePath.endsWith('.mp4'));
    assert.equal(forms.length, 2);
    assert.equal(forms[1].get('mode'), 'fl2va');
    assert.ok((forms[1].get('ref-0.jpg') as File).size > 0);
    assert.equal(payloads.length, 3);
  });
});

test('normal director limits project context to selected characters and scenes', async t => {
  const { dir } = setup(t);
  const store = new ProjectStore(join(dir, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Sequence' });
  await store.updateProject(project.id, { entities: ['Traveler', 'Stranger', 'Hotel'].map((name, i) => ({
    id: String(i), name, kind: i === 2 ? 'scene' : 'character', description: name, visualPrompt: name,
  })) });
  const service = new ProviderService(join(dir, 'config.json'));
  let prompt = '';
  const executor = new WorkflowExecutor(store, {
    ...createWorkflowProviderAdapter(service), checksDispatch: false,
    async generateText(input) {
      prompt = input.prompt;
      return { model: 'mock', text: JSON.stringify({ shots: [{ scene: 'Walk', visualPrompt: 'Lobby', motionPrompt: 'Pan' }] }) };
    },
  });
  const { node } = await store.addNode(project.id, canvas.id, { type: 'director',
    data: { prompt: 'Arrival', selectedEntityIds: ['0', '2'], autoCreateWorkflow: false } });
  await executor.runNode(project.id, canvas.id, node.id);
  assert.match(prompt, /Traveler/);
  assert.match(prompt, /Hotel/);
  assert.doesNotMatch(prompt, /Stranger/);
});

test('plan-only and replanning preserve a normal branch and shared editor inputs', async t => {
  const { dir, lora } = setup(t);
  const store = new ProjectStore(join(dir, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Mixed' });
  const ids = [project.id, canvas.id] as const;
  const { node: normal } = await store.addNode(...ids, { type: 'director', data: { prompt: 'Ordinary' } });
  const { node: script } = await store.addNode(...ids, { type: 'script', data: { contentRating: 'normal' } });
  await store.connectNodes(...ids, { source: normal.id, target: script.id });
  const { node: video } = await store.addNode(...ids, { type: 'video' });
  const { node: director } = await store.addNode(...ids, { type: 'director',
    data: { contentRating: 'adult', prompt: 'Walk', autoCreateWorkflow: false } });
  await store.connectNodes(...ids, { source: video.id, target: director.id });
  const send: typeof fetch = async () => Response.json({ choices: [{ message: { content: JSON.stringify({
    storyBible: {}, shots: ['warmup', 'setup'].map(phase => ({ phase, title: phase, loraId: lora.id,
      shotScript: 'Walk', durationSec: 5 })),
  }) } }] });
  const service = new ProviderService(join(dir, 'config.json'));
  const executor = new WorkflowExecutor(store, createWorkflowProviderAdapter(service), {}, undefined, undefined, { dir, send });
  const plan = await executor.runNode(...ids, director.id);
  assert.equal(plan.canvas.nodes.length, 4);
  assert.deepEqual(plan.node.data.scriptShots?.map(s => s.phase), ['setup', 'warmup']);
  assert.equal(auditStore(dir).get(plan.node.data.adultDirector!.planTraceId!)?.status, 'ok');
  const build = () => executor.runNode(...ids, director.id, { autoCreateWorkflow: true });
  const first = await build();
  const editor = first.canvas.nodes.find(n => n.type === 'editor')!;
  await store.connectNodes(...ids, { source: video.id, target: editor.id });
  const next = await build();
  assert.equal(next.canvas.nodes.length, 8);
  for (const node of next.canvas.nodes.filter(n => n.data.adultVideo)) {
    assert.deepEqual(node.data.adultVideo!.references.map(r => [r.source, r.refId, r.role]),
      [['upstream_video_last_frame', video.id, 'prev_last_frame']]);
  }
  assert.ok(next.canvas.edges.some(e => e.source === video.id && e.target === editor.id));
  assert.ok(next.canvas.edges.some(e => e.source === normal.id && e.target === script.id));
  assert.deepEqual(next.canvas.nodes.find(n => n.id === normal.id), normal);
  assert.equal(next.canvas.nodes.find(n => n.id === script.id)?.data.contentRating, 'normal');
});

test('canvas project quality preserves tier and filters by orientation', () => {
  for (const ratio of ['9:16', '3:4', '4:5']) {
    assert.deepEqual(projectQuality(ratio).keys, ['portrait_fast', 'portrait_standard', 'portrait_hd']);
    assert.deepEqual(outputSize(projectQuality(ratio).qualityPreset), { qualityPreset: 'portrait_fast', width: 352, height: 640 });
    assert.equal(projectQuality(ratio, 'hd').qualityPreset, 'portrait_hd');
  }
  assert.deepEqual(projectQuality('16:9').keys, ['fast', 'standard', 'hd']);
  assert.deepEqual(outputSize(projectQuality('16:9').qualityPreset), { qualityPreset: 'fast', width: 640, height: 352 });
  assert.equal(projectQuality('16:9', 'portrait_standard').qualityPreset, 'standard');
});

test('a pose-only manifest transfers geometry without preserving mannequin identity', async t => {
  const { dir, lora } = setup(t);
  const payloads: string[] = [];
  const writer = directorWriter(dir, async (_, init) => {
    payloads.push(JSON.parse(String(init?.body)).messages.at(-1).content);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      ref2vaPromptEn: script('Walk'), ref2vaPromptZh: script('Walk'),
    }) } }] });
  });
  const shot = newShot({ sessionId: 'test', selectedAssetIds: [] }, 1, 'fast');
  await writer.expand(defaultAdultDirectorConfig().storyBible, { ...shot, loraId: lora.id, shotScript: 'Walk' },
    undefined, false, [{ id: 'pose', refId: 'pose', label: 'Diagram', role: 'pose', source: 'pose_image', refTag: '<Picture 1>' }]);
  assert.match(payloads[0], /<Picture 1>.*attribute_transfer.*camera geometry/);
  assert.doesNotMatch(payloads[0], /fully_preserved/);
});
