import test from 'node:test';
import assert from 'node:assert/strict';
import { runAdultBatch } from '../shared/v2/canvas-adult-batch.ts';
import type { CanvasDocument, ScriptShot } from '../shared/types.ts';

const prompt = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description',
  'overall_soundscape', 'non_diegetic_music'].map(key => key + ': Walk').join('\n');

function fixture() {
  const shots = [1, 2, 3].map(index => ({ index, id: String(index), videoNodeId: 'v' + index })) as ScriptShot[];
  const videos = shots.map(({ index, videoNodeId }) => ({
    id: videoNodeId, type: 'video', data: { contentRating: 'adult', adultVideo: {
      continuityMode: index === 1 ? 'none' : index === 2 ? 'prev_last_frame' : 'prev_last_frame_first',
      ref2vaPromptZh: prompt, ref2vaPromptEn: index === 2 ? 'partial' : prompt,
    }, outputAssets: [{ kind: 'video', relativePath: 'old' }],
    takeHistory: [{ id: 'old', outputAssets: [{ kind: 'video', relativePath: 'old' }] }], activeTakeIndex: 0 },
  }));
  const canvas = {
    nodes: [{ id: 's', data: { contentRating: 'adult', scriptShots: shots } }, ...videos],
    edges: [...videos.map(v => ({ source: 's', target: v.id })),
      { source: 'v1', target: 'v2' }, { source: 'v2', target: 'v3' }],
  } as CanvasDocument;
  const controller = new AbortController();
  const events: string[] = [];
  const ops = {
    current: async () => canvas, invalid: 'invalid', scriptId: 's', progress: () => {},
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
  return { events, controller, ops, run: (all = true) => runAdultBatch(shots.slice().reverse(), all, controller.signal, ops) };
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
    await assert.rejects(run(), /mock failure|abort|invalid/i);
    assert.deepEqual(events, ['expand2', 'v1']);
  }
});
