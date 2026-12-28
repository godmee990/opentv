import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { independentScope, independentStoryboard } from '../shared/independent-storyboard.ts';
import { storyboardPlan } from '../shared/storyboard-plan.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { buildInitialTimelineFromCanvas } from '../web/src/components/workbenches/videoeditor/timelineUtils.ts';
import type { CanvasDocument } from '../shared/types.ts';
import { VALID_PNG_BUFFER, VALID_MP4_BUFFER, VALID_WAV_BUFFER } from './fixtures/media.ts';

const shots = (times: number[]) => times.map((durationSec, i) => ({
  id: 's' + i, index: i + 1, durationSec, title: 'View ' + i, scene: 'Lake', camera: 'Pan ' + i,
  visualPrompt: 'Pine ' + i, motionPrompt: 'Wind ' + i, dialogue: 'Hello ' + i,
}));

for (const type of ['director', 'script'] as const) {
  test(type + ' keeps the original video and independent edits across rebuilds and reorder', () => {
    const times = type === 'script' ? [3, 12, 15] : [5, 6, 7, 7, 7];
    const asset = (kind: string) => ({ kind, relativePath: kind + '.fixture' });
    const canvas = { nodes: [
      { id: type, type, position: { x: 0, y: 0 }, data: { scriptShots: shots(times), inputAssets: [asset('image'), asset('audio')] } },
      { id: 'old', type: 'video', position: { x: 500, y: 0 }, data: { storyboardMode: 'independent', prompt: 'Soft light',
        model: 'local/minimax-h3-ref2va', seed: 42, resolution: '720p', inputAssets: [asset('video')], outputAssets: [asset('video')] } },
    ], edges: [{ source: type, target: 'old' }] } as unknown as CanvasDocument;
    const group = independentStoryboard(canvas, type, canvas.nodes[1]);
    const videos = group.canvas.nodes.filter(n => group.videoIds.includes(n.id));
    assert.deepEqual(videos.map(v => v.data.durationSec), times);
    assert.deepEqual(group.canvas.nodes[1], canvas.nodes[1]);
    assert.deepEqual(independentStoryboard(group.canvas, type), group);
    for (const video of videos) {
      assert.equal(video.data.outputAssets, undefined);
      assert.equal(video.data.seed, 42);
      assert.equal(video.data.resolution, '720p');
      assert.equal(video.data.prompt, 'Soft light');
      const plan = storyboardPlan(group.canvas, video)!;
      assert.equal(plan.mode, 'bound');
      assert.deepEqual(plan.assets.map(a => a.kind), ['image', 'video', 'audio']);
    }
    videos[0].data.prompt = 'Edited light';
    videos[0].data.inputAssets = [];
    const current = group.canvas.nodes[0].data.scriptShots!;
    current.reverse();
    current.splice(1, 1);
    const next = independentStoryboard(group.canvas, type);
    assert.equal(next.videoIds.at(-1), videos[0].id);
    assert.equal(next.canvas.edges.filter(e => e.target === next.editorId).length, times.length - 1);
    assert.equal(next.canvas.nodes.find(n => n.id === videos[0].id)?.data.prompt, 'Edited light');
    assert.equal(storyboardPlan(next.canvas, videos[0])?.assets.length, 0);
    assert.equal(storyboardPlan(next.canvas, videos.at(-1)!)?.assets.length, 3);
    current[0].durationSec = 16;
    assert.throws(() => independentStoryboard(group.canvas, type));
  });
}

test('new director respects automatic graph construction and never calls media providers while writing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'independent-writer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Lake' });
  const ids = [project.id, canvas.id] as const;
  const unexpected = async (): Promise<never> => { throw Error('Unexpected generation'); };
  const executor = new WorkflowExecutor(store, {
    generateImage: unexpected, generateAudio: unexpected, generateVideo: unexpected, decideWriting: unexpected,
    async generateText() {
      return { model: 'fixture', text: JSON.stringify({ shots: shots([3, 5]) }) };
    },
  });
  for (const enabled of [false, true]) {
    const id = 'director-' + enabled;
    await store.addNode(...ids, { type: 'director', id, data: {
      scriptTreatment: 'normal', storyboardMode: 'independent', autoCreateWorkflow: enabled, prompt: 'Lake',
    } });
    const { canvas: result } = await executor.runNode(...ids, id);
    assert.equal(result.nodes.filter(n => n.type === 'video').length, enabled ? 2 : 0);
    assert.equal(result.nodes.filter(n => n.type === 'editor').length, Number(enabled));
    assert.equal(result.nodes.find(n => n.id === id)!.data.scriptShots?.filter(s => s.videoNodeId).length, enabled ? 2 : 0);
  }
});

test('scoped workflow trims, orders, reopens and replaces just one edited clip', async t => {
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  if (!ffmpeg || !ffprobe) return t.skip('Requires FFmpeg');
  const root = await mkdtemp(join(tmpdir(), 'independent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Lake', aspectRatio: '16:9' });
  const ids = [project.id, canvas.id] as const;
  await writeFile(join(project.rootDir, 'assets/images/lake.png'), VALID_PNG_BUFFER);
  const clip = await store.saveAssetBuffer(project.id, { filename: 'waves.mp4', kind: 'video', buffer: VALID_MP4_BUFFER });
  const sound = await store.saveAssetBuffer(project.id, { filename: 'waves.wav', kind: 'audio', buffer: VALID_WAV_BUFFER });
  await store.addNode(...ids, { type: 'script', id: 'story', data: {
    scriptTreatment: 'normal', storyboardMode: 'independent', scriptShots: shots([1, 2]), aspectRatio: '16:9',
    inputAssets: [clip, sound, { id: 'lake', name: 'lake', kind: 'image', relativePath: 'assets/images/lake.png', createdAt: '' }],
  } });
  const group = independentStoryboard(await store.getCanvas(...ids), 'story');
  const { videoIds, editorId } = group;
  const clips = await Promise.all(['red', 'blue'].map(async color => {
    const file = join(root, color + '.mp4');
    execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':size=160x90:rate=24:duration=3', file]);
    return readFile(file);
  }));
  const calls: number[] = [];
  const unexpected = async (): Promise<never> => { throw Error('Unexpected generation'); };
  const executor = new WorkflowExecutor(store, {
    generateImage: unexpected, generateAudio: unexpected, generateText: unexpected, decideWriting: unexpected,
    async generateVideo(input) {
      const i = input.durationSec! - 1;
      assert.equal(input.model, 'local/minimax-h3-ref2va');
      assert.equal(input.referenceImagePaths?.length, 1);
      assert.equal(input.references?.videos.length, 1);
      assert.equal(input.references?.audio.length, 1);
      assert.match(input.prompt, /<Picture 1>[\s\S]*<Video 1>[\s\S]*<Audio 2>/);
      for (const field of ['Pine ', 'Wind ', 'Pan ', 'Hello ']) assert.ok(input.prompt.includes(field + i));
      if (calls.length >= 2) assert.match(input.prompt, /Evening/);
      calls.push(input.durationSec!);
      if (calls.length === 3) throw Error('Synthetic shot failure');
      return { model: input.model!, outputs: [{ buffer: clips[i], mimeType: 'video/mp4' }] };
    },
  });
  group.canvas.nodes.find(n => n.id === videoIds[0])!.position.y = 3000;
  await store.updateCanvas(...ids, { nodes: group.canvas.nodes, edges: group.canvas.edges });
  const run = async (nodeIds: string[]) => {
    const { job } = await executor.runWorkflow(...ids, { nodeIds });
    assert.equal(job.status, 'completed', JSON.stringify(job.error));
    return new ProjectStore(root).getCanvas(...ids);
  };
  const saved = await run(independentScope(group));
  assert.deepEqual(calls.toSorted(), [1, 2]);
  const movie = join(project.rootDir, saved.nodes.find(n => n.id === editorId)!.data.outputAssets![0].relativePath);
  const duration = execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', movie]);
  assert.ok(Math.abs(Number(duration) - 3) < 0.1, duration.toString());
  for (const [time, channel] of [['0.5', 0], ['1.5', 2]] as const) {
    const rgb = execFileSync(ffmpeg, ['-loglevel', 'error', '-ss', time, '-i', movie, '-frames:v', '1', '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
    assert.ok(rgb[channel] > 200);
  }
  assert.deepEqual(buildInitialTimelineFromCanvas(editorId, saved).clips.map(c => c.sourceNodeId), videoIds);
  const reopened = independentStoryboard(saved, 'story');
  assert.deepEqual(independentScope(reopened), [editorId]);
  const unused = {
    normal: { templates: { non_diegetic_music: 'Strings.', subject_definitions: '{{references|No media.}}' } },
    sensitive: { templates: { retention_analysis: 'Hold.' } },
  };
  assert.deepEqual(independentScope(reopened, unused), [editorId]);
  assert.deepEqual(independentScope(reopened, { ...unused, normal: { templates: { retention_analysis: 'Hold.' } } }),
    [...videoIds, editorId]);
  await store.updateNode(...ids, videoIds[1], { data: { prompt: 'Evening', stale: true } });
  const scope = independentScope(independentStoryboard(await store.getCanvas(...ids), 'story'));
  assert.deepEqual(scope, [videoIds[1], editorId]);
  await assert.rejects(executor.runNode(...ids, videoIds[1]), /Synthetic shot failure/);
  const failed = await new ProjectStore(root).getCanvas(...ids);
  assert.deepEqual(failed.nodes.find(n => n.id === videoIds[1])?.data.outputAssets,
    saved.nodes.find(n => n.id === videoIds[1])?.data.outputAssets);
  const retry = independentScope(independentStoryboard(failed, 'story'));
  assert.deepEqual(retry, [videoIds[1], editorId]);
  const edited = await run(retry);
  assert.deepEqual(calls.slice(2), [2, 2]);
  assert.equal(edited.nodes.find(n => n.id === videoIds[0])?.data.takeHistory?.length, 1);
  await store.updateCanvas(...ids, { edges: edited.edges.filter(e => e.source !== videoIds[0]) });
  await assert.rejects(executor.runNode(...ids, editorId), /Missing storyboard clip/);
});
