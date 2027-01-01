import { canvasAdultEn, canvasAdultZh } from '../web/src/i18n/canvas-adult.ts';
import { repairAdultScriptContinuityEdges, syncAdultVideoContinuity } from '../shared/v2/canvas-adult-script.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAdultBatch } from '../shared/v2/canvas-adult-batch.ts';
import type { CanvasDocument, ScriptShot } from '../shared/types.ts';

const prompt = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description',
  'overall_soundscape', 'non_diegetic_music'].map(key => key + ': Walk').join('\n');

function fixture(count = 3, errors: typeof canvasAdultEn = canvasAdultEn) {
  const shots = Array.from({ length: count }, (_, i) => i + 1).map(index => ({ index, id: String(index), videoNodeId: 'v' + index })) as ScriptShot[];
  const videos = shots.map(({ index, videoNodeId }) => ({
    id: videoNodeId, type: 'video', data: { contentRating: 'adult', adultVideo: {
      continuityMode: index === 1 ? 'none' : index !== 3 ? 'prev_last_frame' : 'prev_last_frame_first',
      ref2vaPromptZh: prompt, ref2vaPromptEn: count === 3 && index === 2 ? 'partial' : prompt,
    }, outputAssets: [{ kind: 'video', relativePath: 'old' }],
    takeHistory: [{ id: 'old', outputAssets: [{ kind: 'video', relativePath: 'old' }] }], activeTakeIndex: 0 },
  }));
  const canvas = {
    revision: 'saved', nodes: [{ type: 'script', id: 's', data: { contentRating: 'adult', scriptShots: shots } }, ...videos],
    edges: [...videos.map(v => ({ source: 's', target: v.id })),
      { source: 'v1', target: 'v2' }, { source: 'v2', target: 'v3' }],
  } as CanvasDocument;
  const controller = new AbortController();
  const events: string[] = [];
  const ops = {
    current: async () => canvas, errors, scriptId: 's', progress: (_step: { reused: number }) => {},
    canvas: (): CanvasDocument | undefined => canvas, apply: (graph: CanvasDocument) => { Object.assign(canvas, graph); },
    expand: async (shot: ScriptShot) => {
      events.push('expand' + shot.id);
      videos[shot.index - 1].data.adultVideo.ref2vaPromptEn = prompt;
    },
    render: async (_canvas: CanvasDocument, id: string) => {
      events.push(id);
      const video = videos.find(v => v.id === id)!;
      video.data.outputAssets = [{ kind: 'video', relativePath: id }];
      video.data.takeHistory.push({ id, outputAssets: video.data.outputAssets });
      video.data.activeTakeIndex = 1;
      return id;
    },
  };
  return { canvas, events, controller, ops, run: (all = true) => runAdultBatch(shots.slice().reverse(), all, controller.signal, ops) };
}

test('batch reuses complete prompts and chains only newly selected takes in order', async () => {
  const { events, run } = fixture();
  await run();
  assert.deepEqual(events, ['expand2', 'v1', 'v2', 'v3']);
});

test('force rewrite can stop between shots', async () => {
  const { events, controller, ops, run } = fixture();
  ops.expand = async shot => { events.push(shot.id); controller.abort(); };
  await assert.rejects(run(false), { name: 'AbortError' });
  assert.deepEqual(events, ['1']);
});

test('failure, cancellation and stale takes all stop downstream rendering', async () => {
  for (const reason of ['failed', 'cancel', 'stale']) {
    const { events, controller, ops, run } = fixture();
    ops.render = async (_, id) => {
      events.push(id);
      if (reason === 'failed') throw new Error('mock failure');
      if (reason === 'cancel') controller.abort();
      return 'missing';
    };
    await assert.rejects(run(), /mock failure|abort|Previous shot/i);
    assert.deepEqual(events, ['expand2', 'v1']);
  }
});

test('five ready shots repair the missing fourth-to-fifth frame before the first flush and reuse every prompt', async () => {
  const { canvas, events, ops, run } = fixture(5);
  canvas.edges.push({ id: 'continuity-v4', source: 'v3', target: 'v4' });
  const shots = canvas.nodes[0].data.scriptShots!;
  for (const shot of shots) shot.continuityMode = canvas.nodes[shot.index].data.adultVideo!.continuityMode;
  const original = structuredClone(canvas.nodes[5]);
  let reused = 0;
  ops.progress = step => { reused = step.reused; };
  ops.current = async () => {
    assert.ok(canvas.edges.some(e => e.source === 'v4' && e.target === 'v5'));
    return canvas;
  };
  await run();
  assert.equal(reused, 5);
  assert.deepEqual(events, ['v1', 'v2', 'v3', 'v4', 'v5']);
  assert.deepEqual(canvas.nodes[5].data.adultVideo, original.data.adultVideo);
  assert.equal(repairAdultScriptContinuityEdges(canvas, 's'), canvas);
});

test('Dock continuity modes update the script and managed edge without altering prompts or image inputs', () => {
  let { canvas } = fixture();
  const video = canvas.nodes[2];
  const image = { id: 'reference', source: 'image', target: video.id };
  canvas.edges = [...canvas.edges.filter(e => e.target !== video.id), image];
  for (const mode of ['none', 'prev_last_frame', 'prev_last_frame_first', 'none'] as const) {
    video.data.adultVideo!.continuityMode = mode;
    canvas = syncAdultVideoContinuity(canvas, video);
    assert.equal(canvas.nodes[0].data.scriptShots![1].continuityMode, mode);
    assert.equal(canvas.edges.filter(e => e.source === 'v1' && e.target === video.id).length, mode === 'none' ? 0 : 1);
    assert.ok(canvas.edges.includes(image));
    assert.ok(canvas.edges.some(e => e.source === 's' && e.target === video.id));
    assert.equal(video.data.adultVideo!.ref2vaPromptZh, prompt);
  }
});

test('local continuity repair keeps manual links while prioritizing the preceding shot', () => {
  const { canvas } = fixture();
  const manual = { id: 'manual', source: 'v1', target: 'v3' };
  canvas.edges = [...canvas.edges.filter(e => e.target !== 'v3'), manual];
  const repaired = repairAdultScriptContinuityEdges(canvas, 's', 'v3');
  assert.ok(repaired.edges.includes(manual));
  assert.equal(repaired.edges.find(e => e.target === 'v3')?.source, 'v2');
  assert.equal(repairAdultScriptContinuityEdges(repaired, 's', 'v3'), repaired);
});

test('rewrite repairs an incorrect video input and a missing script edge', async () => {
  const { canvas, run } = fixture();
  canvas.edges = canvas.edges.filter(e => e.target !== 'v3');
  canvas.edges.push({ id: 'wrong', source: 'v1', target: 'v3' });
  await run(false);
  assert.deepEqual(canvas.edges.filter(e => e.target === 'v3').map(e => e.source).sort(), ['s', 'v2']);
});

for (const errors of [canvasAdultEn, canvasAdultZh]) {
  test('batch reports distinct localized errors for ' + errors.saveFailed, async () => {
    const cases = {
      saveFailed: ({ ops }: ReturnType<typeof fixture>) => { ops.canvas = () => undefined; },
      missingRevision: ({ canvas }: ReturnType<typeof fixture>) => { delete canvas.revision; },
      missingVideo: ({ canvas }: ReturnType<typeof fixture>) => { canvas.nodes.pop(); },
      missingScript: ({ canvas }: ReturnType<typeof fixture>) => { canvas.nodes.shift(); },
      missingPrevious: ({ canvas }: ReturnType<typeof fixture>) => { canvas.nodes[1].data.adultVideo!.continuityMode = 'prev_last_frame'; },
      previousUnrendered: ({ ops }: ReturnType<typeof fixture>) => { ops.render = async () => 'no-take'; },
      missingPrompts: ({ ops }: ReturnType<typeof fixture>) => { ops.expand = async () => {}; },
    };
    for (const [key, change] of Object.entries(cases)) {
      const f = fixture(3, errors);
      change(f);
      await assert.rejects(f.run(), { message: errors[key as keyof typeof cases] });
    }
  });
}
