import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ffmpegMedia } from '../server/media/ffmpeg.ts';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CanvasDocument } from '../shared/types.ts';
import { storyboardDirections, storyboardPlan } from '../shared/storyboard-plan.ts';
import { videoOrderInputKey } from '../shared/video-order-inputs.ts';
import { validateCanvasNodeInputs } from '../shared/node-validation.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { buildInitialTimelineFromCanvas } from '../web/src/components/workbenches/videoeditor/timelineUtils.ts';

const shots = [3, 4].map((durationSec, i) => ({
  id: 'shot-' + i, index: i + 1, title: 'shot ' + i, scene: 'station', camera: 'dolly ' + i,
  visualPrompt: 'platform ' + i, motionPrompt: 'walk ' + i, dialogue: 'Sam: train ' + i, durationSec,
}));

test('live graph selects a whole story, a bound shot, or ordered segments, without making stale copies', () => {
  const image = { kind: 'image', relativePath: 'photo.png' };
  const canvas = { nodes: [
    { id: 'd', type: 'director', data: { scriptShots: structuredClone(shots), inputAssets: [image] } },
    { id: 'v', type: 'video', position: { x: 1, y: 2 }, data: { model: 'local/minimax-h3-fl2va', durationSec: 5,
      outputAssets: [{ kind: 'video', durationSec: 7.3, relativePath: 'clip.mp4' }] } },
    { id: 'i', type: 'image', data: { outputAssets: [image] } },
    { id: 'e', type: 'editor', data: {} },
  ], edges: [{ source: 'd', target: 'v' }, { source: 'i', target: 'd' }, { source: 'v', target: 'e' }] } as unknown as CanvasDocument;
  const [director, video] = canvas.nodes;
  const current = () => storyboardPlan(canvas, video)!;
  const key = () => videoOrderInputKey({ aspectRatio: '9:16' }, canvas, video);
  const initial = key();
  assert.equal(current().durationSec, 7);
  assert.equal(current().video.data.model, 'local/minimax-h3-ref2va');
  assert.equal(current().assets.length, 1);
  assert.equal(validateCanvasNodeInputs(canvas, video), null);
  const text = storyboardDirections(current().segments[0], current().manifest, true);
  assert.match(text, /Shot 1 \[0–3s\][\s\S]*Shot 2 \[3–7s\]/);
  assert.equal(text.match(/<Picture 1>/g)?.length, 1);
  assert.equal(buildInitialTimelineFromCanvas('e', canvas).clips[0].durationSec, 7);
  director.data.storyboardMode = 'per-shot';
  assert.deepEqual(current().segments.map(p => p.start), [0, 3]);
  assert.notEqual(key(), initial);
  video.data.storyboardMode = 'whole';
  director.data.scriptShots![0].durationSec = 13;
  assert.deepEqual(current().segments.map(p => p.durationSec), [13, 4]);
  director.data.scriptShots![1].videoNodeId = 'v';
  assert.equal(current().durationSec, 4);
  assert.equal(current().mode, 'bound');
  assert.equal(video.data.durationSec, 5);
});

test('ordinary script edge uses current saved fields once and dispatches a single seven-second request', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-whole-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Fixture' });
  const ids = [project.id, canvas.id] as const;
  await store.addNode(...ids, { type: 'script', id: 's', data: {
    scriptTreatment: 'sensitive', scriptShots: shots, outputText: 'old summary', prompt: 'old brief',
  } });
  await store.addNode(...ids, { type: 'video', id: 'v', data: { durationSec: 5, model: 'local/minimax-h3-fl2va' } });
  await store.connectNodes(...ids, { source: 's', target: 'v' });
  let calls = 0;
  const unexpected = async (): Promise<never> => { throw new Error('unexpected call'); };
  const executor = new WorkflowExecutor(store, {
    generateImage: unexpected, generateAudio: unexpected, generateText: unexpected, decideWriting: unexpected,
    async generateVideo(input) {
      calls++;
      assert.equal(input.mode, 'text-to-video');
      assert.equal(input.durationSec, 7);
      assert.doesNotMatch(input.prompt, /old summary|old brief/);
      for (const shot of shots) for (const field of [shot.camera, shot.dialogue, shot.visualPrompt, shot.motionPrompt]) {
        assert.equal(input.prompt.split(field).length, 2);
      }
      return { model: input.model!, outputs: [{ buffer: Buffer.from('fixture'), mimeType: 'video/mp4' }] };
    },
  });
  const { node } = await executor.runNode(...ids, 'v');
  assert.equal(calls, 1);
  assert.equal(node.data.durationSec, 7);
  assert.equal(node.data.takeHistory?.at(-1)?.durationSec, 7);
});

test('Director inherits sensitive writing and the per-shot controller assembles ordered clips once', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-segments-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Segments' });
  const ids = [project.id, canvas.id] as const;
  await store.addNode(...ids, { type: 'director', id: 'd', data: {
    scriptTreatment: 'sensitive', prompt: 'Direct a scene', storyboardMode: 'per-shot',
  } });
  const calls: number[] = [];
  const unexpected = async (): Promise<never> => { throw new Error('unexpected call'); };
  const executor = new WorkflowExecutor(store, {
    generateImage: unexpected, generateAudio: unexpected, decideWriting: unexpected,
    async generateText(input) {
      assert.equal(input.model, 'google/gemini-3-flash-preview');
      assert.equal(input.providerId, 'openrouter');
      assert.match(input.systemPrompt!, /Simplified Chinese/);
      return { model: input.model!, text: JSON.stringify({ plotPreserved: true, shots: shots.map(s => ({ ...s, storyEvent: 'Direct a scene' })), totalDurationSec: 7 }) };
    },
    async generateVideo(input) {
      assert.ok(input.prompt.includes(shots[calls.length].motionPrompt));
      calls.push(input.durationSec!);
      return { model: input.model!, outputs: [{ buffer: Buffer.from('clip'), mimeType: 'video/mp4' }] };
    },
  });
  t.mock.method(ffmpegMedia, 'stitchClips', async (opts: Parameters<typeof ffmpegMedia.stitchClips>[0]) => {
    assert.deepEqual(opts.clips.map(c => c.durationSec), [3, 4]);
    await writeFile(opts.outputPath, 'assembled');
    return { outputPath: opts.outputPath, durationSec: 7, width: 480, height: 854, hasAudio: false, sizeBytes: 9 };
  });
  const result = await executor.runNode(...ids, 'd');
  const v = result.canvas.nodes.find(n => n.type === 'video')!;
  const { node } = await executor.runNode(...ids, v.id);
  assert.deepEqual(calls, [3, 4]);
  assert.equal(node.data.outputAssets?.length, 1);
  assert.equal(node.data.takeHistory?.length, 1);
  assert.equal(node.data.takeHistory?.[0].durationSec, 7);
  assert.match(node.data.takeHistory![0].prompt!, /walk 0[\s\S]+walk 1/);
  assert.equal((await executor.runNode(...ids, 'd')).canvas.nodes.filter(n => n.type === 'video').length, 1);
});

test('Ref2VA uses per-kind slots, video soundtracks and deduplicated live references across cuts', () => {
  const clip = { kind: 'video', relativePath: 'pond.mp4', role: 'clip' };
  const wav = { kind: 'audio', relativePath: 'water.wav', role: 'ref_audio' };
  const canvas = { nodes: [
    { id: 'pond', type: 'video', position: { x: 0, y: 0 }, data: { outputAssets: [clip] } },
    { id: 's', type: 'script', position: { x: 1, y: 0 }, data: { scriptShots: structuredClone(shots),
      prompt: 'private brief', inputAssets: [wav] } },
    { id: 'v', type: 'video', position: { x: 2, y: 0 }, data: { model: 'local/minimax-h3-fl2va',
      inputAssets: [wav], generateAudio: false } },
  ], edges: [
    { id: 'a', source: 'pond', target: 's', targetHandle: 'video' },
    { id: 'b', source: 's', target: 'v', targetHandle: 'prompt' },
  ] } as unknown as CanvasDocument;
  const [, script, video] = canvas.nodes;
  const plan = () => storyboardPlan(canvas, video)!;
  const key = () => videoOrderInputKey({ aspectRatio: '9:16' }, canvas, video);
  const before = key();
  assert.equal(plan().video.data.mode, 'reference-to-video');
  assert.equal(plan().video.data.model, 'local/minimax-h3-ref2va');
  assert.equal(plan().assets.length, 2);
  assert.equal(validateCanvasNodeInputs(canvas, video, { models: [] }), null);
  assert.equal(storyboardPlan(canvas, plan().video)?.error, undefined);
  const prompt = () => storyboardDirections(plan().segments[0], plan().manifest, true);
  assert.deepEqual(prompt().match(/<[^>]+>/g), ['<Video 1>', '<Audio 1>', '<Audio 2>']);
  assert.doesNotMatch(prompt(), /private brief/);
  canvas.nodes[0].data.outputAssets![0].useSoundtrack = false;
  assert.notEqual(key(), before);
  assert.deepEqual(prompt().match(/<[^>]+>/g), ['<Video 1>', '<Audio 1>']);
  canvas.edges.push({ id: 'direct', source: 'pond', target: 'v', targetHandle: 'ref_video' });
  assert.equal(plan().assets.length, 2);
  video.data.storyboardMode = 'per-shot';
  assert.deepEqual(plan().segments.map(s => s.durationSec), [3, 4]);
  script.data.scriptShots![0].durationSec = 14;
  video.data.storyboardMode = 'whole';
  assert.deepEqual(plan().segments.map(s => s.durationSec), [14, 4]);
  script.data.scriptShots![1].videoNodeId = video.id;
  assert.equal(plan().durationSec, 4);
  assert.match(prompt(), /<Video 1>/);
  canvas.edges[0].targetHandle = 'ref_audio';
  assert.match(plan().error!, /roles/);
  canvas.edges[0].targetHandle = 'video';
  script.data.inputAssets = Array.from({ length: 4 }, (_, i) => ({
    ...script.data.inputAssets![0], relativePath: i + '.wav',
  }));
  assert.match(plan().error!, /3 audio/);
});
