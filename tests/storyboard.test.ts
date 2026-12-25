import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { NodeValidationError } from '../shared/node-validation.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { WorkflowExecutor, type ProviderGatewayLike } from '../server/workflows/executor.ts';
import { checkPlan, shotSeconds, storyboardWriting } from '../server/storyboard.ts';
import { generateCompatibleText } from '../server/providers/compatible.ts';
import { parseShotsFromLlm } from '../server/storyboard-parser.ts';
import { formatUserError } from '../web/src/utils/errorDisplay.ts';
import { resolveTreatment } from '../shared/treatment.ts';
import { storyboardVideo, shotTiming } from '../shared/storyboard-video.ts';
import { editorDimensions } from '../server/workflows/editor-render.ts';
import type { CanvasDocument, ScriptShot } from '../shared/types.ts';

test('storyboards distinguish completed prose refusals, filtered output, truncation and malformed replies', async () => {
  const read = async (content: unknown, finish_reason = 'stop', refusal?: string, native_finish_reason = 'completed') => {
    const result = await generateCompatibleText({ baseUrl: 'https://fixture.invalid/v1', model: 'fixture', messages: [] },
      async () => Response.json({ choices: [{ message: { content, refusal }, finish_reason, native_finish_reason }] }));
    return parseShotsFromLlm(result.content, 'Shot', '', result.finishReason);
  };
  const valid = JSON.stringify({ shots: [{ scene: '我不能帮你。', visualPrompt: '<Picture 1>', durationSec: 2 }] });
  const blocks = [{ type: 'text', text: valid.slice(0, 10) }, { type: 'reasoning', text: 'ignore' },
    { type: 'output_text', text: valid.slice(10) }];
  assert.equal((await read(blocks)).shots[0].visualPrompt, '<Picture 1>');
  await assert.rejects(read('我无法为你编写这份分镜。'), error => {
    assert.match(formatUserError(error, 'zh-CN'), /模型拒绝/);
    return true;
  });
  await assert.rejects(read(null, 'stop', 'declined'), /declined/);
  await assert.rejects(read(valid, 'content_filter'), /declined/);
  await assert.rejects(read([...blocks, { type: 'refusal' }]), /declined/);
  await assert.rejects(read(valid, 'length'), /token limit/);
  await assert.rejects(read('', 'stop', undefined, 'MAX_TOKENS'), /token limit/);
  await assert.rejects(read(''), /empty/);
  await assert.rejects(read('{private}'), { message: 'Storyboard response was not valid JSON.' });
  await assert.rejects(read('{"shots":[{"durationSec":3}]}'), /scene in shot 1/);
});

test('manual storyboard routes skip Decisions, auto resolves once per run and failed runs retain the last script', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'storyboard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Station' });
  const ids = [project.id, canvas.id] as const;
  await store.addNode(...ids, { type: 'script', id: 'script', data: {
    prompt: 'Train. Total 7 seconds. 2+3+2 seconds.', mode: 'llm', model: 'selected-writer',
  } });
  let decisions = 0;
  const prompts: string[] = [];
  let writer = 'google/gemini-3-flash-preview';
  let plan = [2, 3, 2];
  let declined = false;
  const unexpected = async () => { throw new Error('Unexpected generation'); };
  const providers: ProviderGatewayLike = {
    generateVideo: unexpected, generateImage: unexpected, generateAudio: unexpected,
    decideWriting: async () => {
      decisions++;
      return decisions === 3 ? { route: 'review', reason: 'unavailable' } : { route: 'sensitive', confidence: 1 };
    },
    generateText: async input => {
      const sensitive = input.systemPrompt?.includes('Ref2VA');
      assert.equal(input.model, sensitive ? writer : 'selected-writer');
      assert.equal(input.providerId, sensitive ? 'openrouter' : undefined);
      assert.ok(input.model);
      prompts.push(input.systemPrompt ?? '');
      if (declined) return { model: input.model, text: '我无法提供这份分镜。', finishReason: 'stop' };
      return { model: input.model, text: JSON.stringify({ plotPreserved: true, shots: plan.map(durationSec => ({ durationSec, scene: 'Train', storyEvent: 'Train' })) }) };
    },
  };
  const executor = new WorkflowExecutor(store, providers);
  const run = () => executor.runNode(...ids, 'script');
  const get = async () => (await store.getCanvas(...ids)).nodes[0].data;
  await run();
  assert.equal(decisions, 1);
  assert.equal((await get()).scriptTreatment, undefined);
  for (const scriptTreatment of ['normal', 'sensitive', 'auto'] as const) {
    if (scriptTreatment === 'auto') {
      writer = 'chosen-writer';
      await store.updateNode(...ids, 'script', { data: { sensitiveWriter: { model: writer, providerId: 'openrouter' } } });
    }
    await store.updateNode(...ids, 'script', { data: { scriptTreatment } });
    await run();
    const data = await get();
    assert.equal(data.scriptTreatment, scriptTreatment);
    assert.equal(data.scriptDecision, scriptTreatment === 'normal' ? 'general' : 'sensitive');
    assert.equal(data.scriptDurationSec, 7);
    assert.equal(decisions, scriptTreatment === 'auto' ? 2 : 1);
    assert.equal(prompts.at(-1)?.includes('Ref2VA'), scriptTreatment !== 'normal');
  }
  const before = await get();
  const saved = await store.getCanvas(...ids);
  assert.equal(resolveTreatment(saved, saved.nodes[0]).sensitive, true);
  assert.equal(before.model, 'selected-writer');
  await assert.rejects(run(), { name: NodeValidationError.name, message: /Script review/ });
  assert.equal(decisions, 3);
  assert.equal(prompts.length, 4);
  const failed = await store.getCanvas(...ids);
  assert.equal(resolveTreatment(failed, failed.nodes[0]).sensitive, false);
  assert.deepEqual((await get()).scriptShots, before.scriptShots);
  await store.updateNode(...ids, 'script', { data: { scriptTreatment: 'normal' } });
  plan = [3, 2, 2];
  await assert.rejects(run(), /timing/);
  declined = true;
  await assert.rejects(run(), /declined/);
  assert.equal((await get()).outputText, before.outputText);
  assert.deepEqual((await get()).scriptShots, before.scriptShots);
  assert.equal((await get()).scriptDecision, before.scriptDecision);
  declined = false;
  plan = [2, 3, 2];
  await store.addNode(...ids, { type: 'script', id: 'upstream', data: { scriptTreatment: 'sensitive' } });
  await store.connectNodes(...ids, { source: 'upstream', target: 'script' });
  await store.updateNode(...ids, 'script', { data: { scriptTreatment: 'auto' } });
  await run();
  assert.equal(decisions, 3);
  assert.equal((await get()).scriptDecision, 'sensitive');
  assert.equal((await get()).scriptTreatment, 'auto');
  await store.updateNode(...ids, 'upstream', { data: { scriptTreatment: 'normal' } });
  const changed = await store.getCanvas(...ids);
  assert.equal(resolveTreatment(changed, changed.nodes[0]).sensitive, false);
  await run();
  assert.equal(decisions, 4);
});

test('shot plans never guess a missing duration and reflect selected take and timeline', async () => {
  for (const durationSec of [undefined, null, 0, 1.2, 16, true]) assert.throws(() => shotSeconds({ durationSec }));
  assert.equal(shotSeconds({ duration: '12' }), 12);
  const shots = [2, 3, 2].map(durationSec => ({ durationSec }));
  assert.equal(checkPlan('全片7秒，第一镜2秒、第二镜3秒、第三镜2秒', shots, {}), 7);
  assert.equal(checkPlan('第二镜3秒', shots, {}), 7);
  assert.throws(() => checkPlan('Shot 2: 2 seconds', shots, {}));
  assert.throws(() => checkPlan('8-second film', shots, {}));
  assert.throws(() => checkPlan('全片8秒', shots, {}));
  assert.throws(() => checkPlan('', shots, { totalDurationSec: 9 }));
  assert.deepEqual(editorDimensions('9:16', '480p'), { width: 480, height: 854 });
  const shot = { durationSec: 2, visualPrompt: 'A', motionPrompt: 'B', videoNodeId: 'v' } as ScriptShot;
  assert.equal(storyboardVideo(shot).durationSec, 2);
  assert.equal(storyboardVideo(shot).videoTreatment, undefined);
  const canvas = { nodes: [
    { id: 'v', data: { activeTakeIndex: 0, takeHistory: [{ durationSec: 2, outputMetadataSource: 'file', outputAssets: [{ durationSec: 2.333 }] }] } },
    { data: { editorTimeline: { clips: [{ sourceNodeId: 'v', durationSec: 1.75 }] } } },
  ] } as CanvasDocument;
  assert.equal(shotTiming(canvas, shot), '2s / 2s / 2.333s / 1.75s');
  const { guidance } = await storyboardWriting({}, 'sensitive', 'Train', 2);
  assert.match(guidance, /<Picture 1>, <Picture 2>/);
  assert.doesNotMatch(guidance, /<Picture 3>/);
});

test('sensitive story events remain verbatim and separate from visual staging', () => {
  const storyEvent = '成年恋人自愿共度一夜';
  const ending = '清晨她独自乘船离开';
  const brief = storyEvent + '。她说：“明天见。”' + ending + '。';
  const shots = [{ storyEvent, scene: '灯光渐暗', dialogue: '明天见。', durationSec: 3 },
    { storyEvent: ending, scene: '码头远景', durationSec: 4 }];
  const parse = (plotPreserved: boolean) => parseShotsFromLlm(JSON.stringify({ shots, plotPreserved }), 'Shot', brief, 'stop', true);
  assert.equal(parse(true).shots[0].storyEvent, storyEvent);
  assert.equal(parse(true).shots[1].storyEvent, ending);
  assert.throws(() => parse(false), /original plot/);
  shots[0].dialogue = '替换台词';
  assert.throws(() => parse(true), /original dialogue/);
  shots[0].dialogue = '明天见。';
  shots[0].storyEvent = '安慰受伤的朋友';
  assert.throws(() => parse(true), /original plot/);
});
