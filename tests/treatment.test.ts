import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CanvasDocument } from '../shared/types.ts';
import { decisionKey, resolveTreatment } from '../shared/treatment.ts';
import { optimizeNodePrompt, translateNodePrompt } from '../server/prompt-optimizer.ts';
import { videoOrderInputKey } from '../shared/video-order-inputs.ts';

test('edges and shot bindings follow live sources, stop at Normal, and never feed back a disconnected choice', () => {
  const canvas = {
    nodes: [
      { id: 's', type: 'script', data: { scriptShots: [{ videoNodeId: 'v' }, { videoNodeId: 'u' }] } },
      { id: 'v', type: 'video', data: { model: 'local/minimax-h3-ref2va' } },
      { id: 'u', type: 'video', data: { videoTreatment: 'normal' } },
      { id: 'w', type: 'video', data: {} },
    ],
    edges: [{ source: 'u', target: 'w' }, { source: 'v', target: 'w' }, { source: 'w', target: 'v' }],
  } as unknown as CanvasDocument;
  const [s, v, u, w] = canvas.nodes;
  const key = () => videoOrderInputKey({ aspectRatio: '9:16' }, canvas, v);
  const initial = key();
  s.data.scriptTreatment = 'sensitive';
  assert.notEqual(key(), initial);
  assert.equal(resolveTreatment(canvas, u).sensitive, false);
  assert.equal(resolveTreatment(structuredClone(canvas), w).inherited, true);
  assert.equal(v.data.videoTreatment, undefined);
  assert.equal(v.data.model, 'local/minimax-h3-ref2va');
  v.data.videoTreatment = 'normal';
  assert.equal(resolveTreatment(canvas, w).sensitive, false);
  v.data.videoTreatment = 'auto';
  s.data.scriptShots = [];
  assert.equal(resolveTreatment(canvas, w).sensitive, false);
  assert.equal(key(), initial);
  canvas.edges.push({ id: 'sv', source: 's', target: 'v' });
  assert.equal(resolveTreatment(canvas, w).inherited, true);
  Object.assign(s.data, { scriptTreatment: 'auto', scriptDecision: 'sensitive', status: 'completed', prompt: 'rain' });
  s.data.inputAssets = [{ id: 'dot', kind: 'image', relativePath: 'dot.png', name: 'dot', createdAt: '2026-12-24T00:00:00.000Z', url: '/temporary' }];
  s.data.decisionKey = decisionKey(canvas, s);
  delete s.data.inputAssets[0].url;
  assert.equal(resolveTreatment(canvas, w).inherited, true);
  assert.equal(resolveTreatment(canvas, s).treatment, 'auto');
  s.data.prompt = 'sun';
  assert.equal(resolveTreatment(canvas, w).sensitive, false);
});

test('sensitive video assistance uses Flash only on request', async () => {
  const calls: unknown[] = [];
  const provider = { generateText: async ({ model, providerId }: { model?: string; providerId?: string }) => {
    calls.push([model, providerId]);
    return { text: 'rain', model: model ?? 'default' };
  } };
  const input = { nodeType: 'video' as const, prompt: 'rain', sensitive: true };
  await optimizeNodePrompt(provider, input);
  await translateNodePrompt(provider, input);
  await optimizeNodePrompt(provider, { ...input, sensitive: false });
  const flash = ['google/gemini-3-flash-preview', 'openrouter'];
  const custom = { ...input, sensitiveWriter: { model: 'my-writer', providerId: 'my-provider' } };
  await optimizeNodePrompt(provider, custom);
  await translateNodePrompt(provider, custom);
  await translateNodePrompt(provider, { ...custom, sensitive: false });
  const selected = ['my-writer', 'my-provider'];
  assert.deepEqual(calls, [flash, flash, [undefined, undefined], selected, selected, [undefined, undefined]]);
});
