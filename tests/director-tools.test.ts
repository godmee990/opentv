import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { directorRoutes } from '../server/director-center.ts';
import { sectionRegistry } from '../shared/h3-sections.ts';
import { sensitiveWriter } from '../shared/treatment.ts';
import { suggestionModel } from '../shared/lora.ts';
import { sensitiveFraming, storyboardDirections, storyboardPlan, storyboardPreview, storySegments } from '../shared/storyboard-plan.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { ffmpegMedia } from '../server/media/ffmpeg.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { captureRunInputs, fingerprint } from '../server/workflows/run-review.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'director-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let keys = 0;
  const app = directorRoutes(root, { getAgentProviderApiKey: async () => {
    keys++;
    return 'synthetic-secret';
  } });
  const post = (path: string, body: unknown) => app.request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { root, post, keys: () => keys };
}

test('local preview and the only paid call use the same selected model and production messages', async t => {
  const { post, keys } = await fixture(t);
  const model = suggestionModel;
  const input = { signature: undefined as string | undefined, story: 'A boat docks.', writer: 'script', treatment: 'sensitive', model };
  const sent: { messages: unknown; model: string }[] = [];
  let content = JSON.stringify({ plotPreserved: true, shots: [{ scene: 'Boat', storyEvent: input.story, durationSec: 4 }] });
  let returned = model;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: model, name: 'Flash',
      supported_parameters: ['response_format'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ model: returned, choices: [{ finish_reason: 'stop', message: { content } }] });
  });
  await post('/scripts', { revision: 0, prompts: { general: 'Wide', sensitive: 'Hold' } });
  const preview = await (await post('/preview', input)).json();
  assert.match(preview.systemPrompt, /^Hold\nPlan/);
  assert.equal(preview.systemPrompt.match(/Plan totalDurationSec/g).length, 1);
  assert.equal(keys(), 0);
  assert.equal(sent.length, 0);
  assert.equal((await post('/generate', { ...input, model: 'other' })).status, 400);
  assert.deepEqual(await (await post('/generate', input)).json(), { error: 'stale' });
  input.signature = preview.signature;
  assert.deepEqual(await (await post('/generate', { ...input, story: 'New' })).json(), { error: 'stale' });
  assert.equal(keys(), 0);
  const requests = await Promise.all([post('/generate', input), post('/generate', input)]);
  assert.deepEqual(requests.map(r => r.status).sort(), [200, 409]);
  const output = await requests.find(r => r.ok)!.json();
  assert.equal(output.result.totalDurationSec, 4);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].model, model);
  assert.deepEqual(sent[0].messages, [{ role: 'system', content: preview.systemPrompt }, { role: 'user', content: preview.prompt }]);
  returned = 'substitute';
  assert.deepEqual(await (await post('/generate', input)).json(), { error: 'invalid' });
  returned = model;
  content = '{"refusal":true}';
  assert.deepEqual(await (await post('/generate', input)).json(), { error: 'refused' });
  content = 'malformed private content';
  assert.deepEqual(await (await post('/generate', input)).json(), { error: 'invalid' });
  assert.equal(sent.length, 4);
});

test('bench configuration errors and timeouts are private and never retried', async t => {
  const { root, post } = await fixture(t);
  const request = { story: 'Dock', writer: 'director', treatment: 'normal', model: suggestionModel };
  const body = { ...request, signature: (await (await post('/preview', request)).json()).signature };
  const missing = directorRoutes(root, { getAgentProviderApiKey: async () => { throw Error('private failure'); } });
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    attempts++;
    throw new DOMException('private timeout', 'TimeoutError');
  });
  const response = await missing.request('/generate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.deepEqual(await response.json(), { error: 'configure' });
  assert.equal(attempts, 0);
  assert.deepEqual(await (await post('/generate', body)).json(), { error: 'timeout' });
  assert.equal(attempts, 1);
});

test('catalog errors, unsupported JSON and edits during catalog lookup prevent dispatch', async t => {
  const { post } = await fixture(t);
  const input = { writer: 'director', treatment: 'normal', story: 'Lake', model: suggestionModel };
  const { signature } = await (await post('/preview', input)).json();
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.ok(String(url).endsWith('/models'));
    count++;
    if (count === 1) throw Error('private');
    if (count === 3) await post('/h3', { revision: 0, profiles: { normal: { summary: 'Day' }, sensitive: {} } });
    return Response.json({ data: [{ id: suggestionModel, name: 'Flash', supported_parameters: count === 2 ? [] : ['response_format'],
      architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
  });
  for (const error of ['network', 'unsupported', 'stale']) {
    assert.deepEqual(await (await post('/generate', { ...input, signature })).json(), { error });
  }
  assert.equal(count, 3);
});

const shot = { id: 'boat', index: 1, title: 'Dock', scene: 'Lake', visualPrompt: 'Mist', durationSec: 10 };
test('stock H3 bytes, protected silence and validated overrides', async t => {
  const { post } = await fixture(t);
  assert.equal((await post('/h3', { revision: 0, profiles: { normal: { summary: 'Keep summary tight' }, sensitive: {} } })).status, 200);
  const segment = storySegments([shot]).segments[0];
  const stock = [
    'subject_definitions\nUse the subjects described in the shots.',
    'summary\n10s. Dock',
    'retention_analysis\nMaintain identity, wardrobe and spatial continuity through cuts. Follow the staged actions instead of freezing the reference pose.',
    'detailed_description\nShot 1 [0–10s] Dock\nLake\nMist',
    'overall_soundscape\nSilent. No voices or effects.',
    'non_diegetic_music\nNone.',
  ].join('\n\n');
  assert.equal(storyboardDirections(segment, [], true), stock);
  assert.equal(storyboardDirections(segment, [], true, '', { overall_soundscape: 'Wind', non_diegetic_music: 'Jazz' }), stock);
  for (const normal of [{ fake: 'field' }, { summary: '' }, { summary: '<Video 2>' }, { summary: '{{duration}}' },
    { summary: 'summary: Fake' }, { summary: '{token}' }, { summary: 'x\nsummary' }, { summary: 'x'.repeat(1001) }]) {
    assert.equal((await post('/h3', { revision: 0, profiles: { normal, sensitive: {} } })).status, 400);
  }
});

for (const legacy of [true, false]) test('automatic H3 uses one decision and the same custom profile on both sides of the split, legacy=' + legacy, async t => {
  const { root, post } = await fixture(t);
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Lake' });
  const ids = [project.id, canvas.id] as const;
  await store.addNode(...ids, { id: 's', type: 'script', data: {
    scriptShots: [shot, { ...shot, index: 2, id: 'b', title: 'Return' }], scriptTreatment: 'normal',
  } });
  await store.addNode(...ids, { id: 'v', type: 'video', data: { prompt: 'Dawn', model: 'local/minimax-h3-fl2va' } });
  await store.connectNodes(...ids, { source: 's', target: 'v' });
  const live = await store.getCanvas(...ids);
  const plan = storyboardPlan(live, live.nodes.find(n => n.id === 'v')!)!;
  const key = async () => fingerprint(await captureRunInputs(store, project, live, plan.video, undefined));
  const original = await key();
  const templates = {
    normal: { ...sectionRegistry, retention_analysis: 'Day' },
    sensitive: { ...sectionRegistry, detailed_description: 'Moving mist\n{{timedShotsAndDialogue}}' },
  };
  const profiles = { normal: { summary: 'Day' }, sensitive: { detailed_description: 'Moving mist' } };
  const edit = legacy ? { revision: 0, profiles } : { revision: 0, templates };
  assert.equal((await post('/h3', edit)).status, 200);
  assert.equal((await post('/h3', edit)).status, 409);
  const sensitive = legacy ? profiles.sensitive : { templates: templates.sensitive };
  assert.notEqual(await key(), original);
  let decisions = 0;
  const requests: string[] = [];
  const unexpected = async (): Promise<never> => { throw Error('unexpected'); };
  const executor = new WorkflowExecutor(store, {
    generateImage: unexpected, generateAudio: unexpected, generateText: unexpected,
    decideWriting: async () => { decisions++; return { route: 'sensitive', confidence: 1 }; },
    generateVideo: async input => {
      requests.push(input.prompt);
      return { model: input.model!, outputs: [{ buffer: Buffer.from('clip'), mimeType: 'video/mp4' }] };
    },
  });
  t.mock.method(ffmpegMedia, 'stitchClips', async (opts: Parameters<typeof ffmpegMedia.stitchClips>[0]) => {
    await writeFile(opts.outputPath, 'assembled');
    return { outputPath: opts.outputPath, durationSec: 20, width: 480, height: 854, hasAudio: false, sizeBytes: 9 };
  });
  const resolved = { ...plan.video, data: { ...plan.video.data, videoTreatment: 'sensitive' as const } };
  const preview = await executor.previewH3(project, live, resolved, new Set(), () => true);
  assert.equal(preview.pending, false);
  assert.equal(preview.prompt, storyboardPreview(plan, true, sensitive));
  await assert.rejects(executor.runNode(...ids, 'v', { storyboardSettings: new Map([['v', 'obsolete']]) }), /settings changed/);
  assert.equal(requests.length, 0);
  const { node } = await executor.runNode(...ids, 'v');
  assert.equal(decisions, 1);
  assert.equal(requests.length, 2);
  for (const text of requests) {
    assert.equal(text.split('Moving mist').length, 2);
    assert.ok(text.endsWith(sensitiveFraming));
    assert.doesNotMatch(text, /Day/);
  }
  assert.match(requests[1], /Return/);
  assert.equal(requests.join('\n\n'), storyboardPreview(plan, true, sensitive));
  assert.equal(node.data.takeHistory?.at(-1)?.prompt, requests.join('\n\n'));
});

test('the bench and script node use the same messages and refuse stale template previews', async t => {
  const { root, post, keys } = await fixture(t);
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Lake' });
  const expected = [];
  const received: unknown[] = [];
  const unexpected = async (): Promise<never> => { throw Error('Unexpected media request'); };
  const executor = new WorkflowExecutor(store, {
    generateImage: unexpected, generateAudio: unexpected, generateVideo: unexpected, decideWriting: unexpected,
    async generateText(input) {
      received.push([input.model, input.systemPrompt, input.prompt]);
      return { model: input.model!, text: JSON.stringify({ plotPreserved: true, shots: [{ scene: 'Dock', storyEvent: 'Boat', durationSec: 3 }] }) };
    },
  });
  for (const treatment of ['normal', 'sensitive'] as const) {
    const request = { treatment, writer: 'script', model: treatment === 'normal' ? suggestionModel : sensitiveWriter.model, story: 'Boat' };
    const preview = await (await post('/preview', request)).json();
    assert.deepEqual(preview.templates, sectionRegistry);
    expected.push([request.model, preview.systemPrompt, preview.prompt]);
    await store.addNode(project.id, canvas.id, { type: 'script', id: treatment,
      data: { prompt: request.story, scriptTreatment: treatment, model: suggestionModel } });
    await executor.runNode(project.id, canvas.id, treatment);
  }
  assert.deepEqual(received, expected);
  const request = { treatment: 'normal', writer: 'script', model: suggestionModel, story: 'Boat' };
  const { signature } = await (await post('/preview', request)).json();
  const normal = { ...sectionRegistry, summary: 'Scene {{shotTitles}} ({{duration}} seconds)' };
  assert.equal((await post('/h3', { revision: 0, templates: { normal, sensitive: sectionRegistry } })).status, 200);
  assert.deepEqual(await (await post('/generate', { ...request, signature })).json(), { error: 'stale' });
  assert.deepEqual((await (await post('/preview', request)).json()).templates, normal);
  assert.equal(keys(), 0);
});
