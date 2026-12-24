import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyWriting, decisionModel, requestsWriting, sensitiveGuidance, writingGuidance } from '../server/creative-decision.ts';
import { sensitiveFraming } from '../shared/storyboard-plan.ts';
import { optimizeNodePrompt } from '../server/prompt-optimizer.ts';
import { buildInitialTimelineFromCanvas } from '../web/src/components/workbenches/videoeditor/timelineUtils.ts';
import type { CanvasDocument } from '../shared/types.ts';
import { videoGenerationPrompt } from '../server/video-treatment.ts';

test('video keeps manual treatment separate from current auto decisions and never guesses on errors', async () => {
  const node = { id: 'v', type: 'video', data: {} } as CanvasDocument['nodes'][number];
  const seen: string[] = [];
  const writer = { decideWriting: async (state: string) => {
    seen.push(state);
    return { route: seen.length === 1 ? 'general' as const : 'sensitive' as const, confidence: 1 };
  } };
  const render = (prompt: string) => videoGenerationPrompt(writer, prompt, 'reference-to-video', node, [], 1);
  assert.equal(await render('letter'), 'letter');
  assert.equal(node.data.videoTreatment, undefined);
  node.data.videoTreatment = 'auto';
  assert.equal(await render('survivor'), 'survivor\n' + sensitiveFraming);
  assert.deepEqual(seen.map(s => JSON.parse(s).prompt), ['letter', 'survivor']);
  assert.equal(node.data.videoTreatment, 'auto');
  await assert.rejects(videoGenerationPrompt({}, 'brief', 'text-to-video', node, [], 0), /Video review/);
  node.data.videoTreatment = 'normal';
  assert.equal(await render('original'), 'original');
  const quoted = 'A film critic discusses how to keep explicit sex acts off screen.';
  assert.equal(await render(quoted), quoted);
  node.data.videoTreatment = 'sensitive';
  assert.equal(await render('original'), 'original\n' + sensitiveFraming);
  assert.equal(await render(quoted), quoted + (await render('original')).slice('original'.length));
  Object.assign(node.data, { videoTreatment: 'other' });
  await assert.rejects(render('invalid'), /Invalid video treatment/);
  assert.equal(seen.length, 2);
});

test('Decisions uses the scoped endpoint and requires a clear, typed choice', async () => {
  const answer = {
    type: 'choice', choice: 'general', confidence: 0.95,
    probabilities: { general: 0.95, sensitive: 0.04, review: 0.01 },
  };
  let request: Request | undefined;
  const decide = (changes: object) => classifyWriting('brief', 'fixture', undefined, async (url, init) => {
    request = new Request(url, init);
    return Response.json({ model: decisionModel + '-20261215', answers: { writing: { ...answer, ...changes } } });
  });
  assert.deepEqual(await decide({}), { route: 'general', confidence: 0.95 });
  assert.equal(request?.url, 'https://openrouter.ai/api/v1/decisions');
  assert.equal(request?.method, 'POST');
  assert.equal(request?.redirect, 'error');
  assert.equal(request?.headers.get('authorization'), 'Bearer fixture');
  const body = await request?.json();
  assert.equal(body.model, 'google/gemini-decision-2');
  assert.equal(body.state, 'brief');
  assert.equal(body.questions.writing.type, 'choice');
  for (const changes of [{ choice: 'sensitive' }, { type: 'score' }, { choice: 'unknown' },
    { confidence: -1 }, { probabilities: null }, { choice: 'review' }]) {
    assert.equal((await decide(changes)).route, 'review');
  }
  assert.equal((await decide({ choice: 'review', probabilities: { general: 0.01, sensitive: 0.04, review: 0.95 } })).route, 'sensitive');
  assert.equal((await decide({ confidence: 0.51 })).route, 'sensitive');
  assert.equal((await decide({ probabilities: { general: 0.6, sensitive: 0.4, review: 0 } })).route, 'sensitive');
  assert.deepEqual(await classifyWriting('brief', undefined), { route: 'review', reason: 'credentials' });
  assert.equal((await classifyWriting('brief', 'fixture', undefined, async () => new Response('', { status: 429 }))).route, 'review');
});

test('script rewrites check the edited prompt before writing and never fall back on review', async () => {
  const calls: string[] = [];
  const input = { nodeType: 'script' as const, prompt: 'Rewrite a story about recovery' };
  const generateText = async ({ systemPrompt }: { systemPrompt?: string }) => {
    calls.push('write');
    assert.ok(systemPrompt?.includes(sensitiveGuidance.trim()));
    return { text: 'revised', model: 'fixture' };
  };
  const result = await optimizeNodePrompt({
    decideWriting: async state => {
      calls.push(state);
      return { route: 'sensitive', confidence: 0.97 };
    }, generateText,
  }, input);
  assert.equal(result.optimizedPrompt, 'revised');
  await assert.rejects(optimizeNodePrompt({
    decideWriting: async () => ({ route: 'review', reason: 'ambiguous' }), generateText,
  }, input), /review required/);
  assert.deepEqual(calls, [input.prompt, 'write']);
  assert.equal(await writingGuidance({ decideWriting: async () => ({ route: 'general', confidence: 1 }) }, 'brief'), '');
  assert.equal(requestsWriting(input.prompt), true);
  assert.equal(requestsWriting('写一部短剧'), true);
  assert.equal(requestsWriting('What is the frame rate?'), false);
  assert.equal(requestsWriting('Render this existing video'), false);
});

test('a bound Ref2VA shot keeps planned playback time and measured source length', () => {
  const canvas = {
    nodes: [
      { id: 'script', type: 'script', data: { scriptShots: [{ durationSec: 2, videoNodeId: 'take' }] } },
      { id: 'take', type: 'video', position: { x: 0, y: 0 }, data: {
        model: 'local/minimax-h3-ref2va', durationSec: 5,
        outputAssets: [{ kind: 'video', relativePath: 'assets/videos/test.mp4', durationSec: 2.33 }],
      } },
    ], edges: [{ source: 'take', target: 'editor' }],
  } as CanvasDocument;
  const [clip] = buildInitialTimelineFromCanvas('editor', canvas).clips;
  assert.equal(clip.durationSec, 2);
  assert.equal(clip.trimEndSec, 2);
  assert.equal(clip.sourceDurationSec, 2.33);
});
