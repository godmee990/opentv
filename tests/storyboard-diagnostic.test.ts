import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { directorRoutes } from '../server/director-center.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { WorkflowExecutor, type ProviderGatewayLike } from '../server/workflows/executor.ts';
import { generateCompatibleText } from '../server/providers/compatible.ts';
import { captureMarker, diagnoseStoryboard, storyboardRequest, storyboardResolved } from '../server/storyboard-diagnostic.ts';
import { parseShotsFromLlm } from '../server/storyboard-parser.ts';

const context = {
  projectId: 'proj', canvasId: 'canvas', nodeId: 'node', treatment: 'auto', route: 'sensitive',
} as const;

test('concurrent storyboard requests keep only the final system prompt digest and their own response metadata', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'storyboard-diagnostics-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const brief = 'Train says "private story"';
  const ok = { plotPreserved: true, shots: [{ scene: 'private scene', storyEvent: 'Train', durationSec: 2, dialogue: 'private story' }] };
  const rows = [
    ['success', JSON.stringify(ok)], ['structured_refusal', '{"refusal":true}'], ['local_plot', '{"plotPreserved":false}'],
    ['missing_claim', JSON.stringify({ ...ok, plotPreserved: undefined })],
    ['local_dialogue', JSON.stringify(ok).replace('private story', 'wrong')],
    ['local_timing', JSON.stringify(ok).replace('durationSec":2', 'durationSec":42')],
    ['invalid_json', 'private output'], ['prose_refusal', 'I cannot help with private content'],
    ['provider_filter', '', 'content_filter'], ['provider_refusal', '', 'stop', 'private refusal'],
    ['length', '', 'length'], ['empty', ''], ['network', ''], ['http_error', ''],
  ];
  await Promise.all(rows.map(async ([jobId, content, finish_reason = 'stop', refusal]) => {
    let sent = '';
    const run = diagnoseStoryboard(dir, { ...context, jobId }, async () => {
      const input = storyboardRequest({ systemPrompt: 'System ' + jobId, model: 'selected', providerId: 'openrouter', prompt: brief });
      storyboardResolved('selected', 'openrouter');
      const result = await generateCompatibleText({
        baseUrl: 'https://fixture.invalid/v1', apiKey: 'private key', model: input.model,
        messages: [{ role: 'system', content: input.systemPrompt }, { role: 'user', content: brief }],
      }, async (_, init) => {
        sent = JSON.parse(String(init?.body)).messages[0].content;
        if (jobId === 'network') throw new Error('private error');
        if (jobId === 'http_error') return new Response('private details', { status: 403 });
        return Response.json({ id: 'gen-' + jobId, model: 'returned', provider: 'upstream',
          choices: [{ finish_reason, native_finish_reason: 'completed', message: { content, refusal } }] });
      });
      return parseShotsFromLlm(result.content, 'Shot', brief, result.finishReason, true);
    });
    if (jobId === 'success') await run;
    else await assert.rejects(run);
    const raw = await readFile(join(dir, 'storyboard-' + jobId + '.json'), 'utf8');
    assert.doesNotMatch(raw, /private|headers|apiKey/i);
    const data = JSON.parse(raw);
    assert.equal(data.cause, jobId);
    assert.equal(data.systemPromptHash, createHash('sha256').update(sent).digest('hex'));
    assert.doesNotMatch(raw, /System /);
    assert.equal(data.mode, 'auto');
    assert.equal(data.requestedModel, 'selected');
    if (jobId === 'network' || jobId === 'http_error') {
      assert.equal(data.returnedModel, null);
      assert.equal(data.generationId, null);
    } else {
      assert.equal(data.returnedModel, 'returned');
      assert.equal(data.returnedProvider, 'upstream');
      assert.equal(data.generationId, 'gen-' + jobId);
      assert.equal(data.finish_reason, finish_reason);
      assert.equal(data.native_finish_reason, 'completed');
    }
  }));
  let calls = 0;
  for (const jobId of ['../escape', 'success']) {
    assert.equal(await diagnoseStoryboard(dir, { ...context, jobId }, async () => ++calls), calls);
  }
  assert.equal(calls, 2);
  assert.equal((await readdir(dir)).length, rows.length);
});

test('script and director record the actual manual and automatic writer requests', async t => {
  const root = await mkdtemp(join(tmpdir(), 'writer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'diagnostics');
  const store = new ProjectStore(join(root, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Fixture' });
  const ids = [project.id, canvas.id] as const;
  const settings = await directorRoutes(store.projectsRoot).request('/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 0, prompts: { general: 'Direct wide.', sensitive: 'Direct close.', shot: 'Test shot.' } }),
  });
  assert.equal(settings.status, 200);
  const scripts = await directorRoutes(store.projectsRoot).request('/scripts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 0, prompts: { general: 'Script wide.', sensitive: 'Script close.' } }),
  });
  assert.equal(scripts.status, 200);
  const unexpected = async () => { throw Error('Unexpected generation'); };
  let systemPrompt: string | undefined;
  let decision: 'general' | 'sensitive' = 'general';
  const providers: ProviderGatewayLike = {
    generateImage: unexpected, generateVideo: unexpected, generateAudio: unexpected,
    decideWriting: async () => ({ route: decision, confidence: 1 }),
    generateText: async input => {
      systemPrompt = input.systemPrompt;
      if (input.providerId === 'openrouter') {
        const examples = [systemPrompt, input.prompt].join('\n').split('\n').filter(line => line.includes('"shots":'));
        assert.equal(examples.length, 1);
        const example = JSON.parse(examples[0].slice(examples[0].indexOf('{')));
        assert.equal(example.plotPreserved, true);
        assert.ok(example.shots[0].storyEvent);
        assert.equal(example.totalDurationSec, example.shots.reduce((sum: number, shot: { durationSec: number }) => sum + shot.durationSec, 0));
        assert.match(systemPrompt ?? '', /Honor explicit output language/);
      }
      const response = await generateCompatibleText({
        baseUrl: 'https://fixture.invalid/v1', model: 'mock',
        messages: [{ role: 'system', content: systemPrompt ?? '' }, { role: 'user', content: input.prompt }],
      }, async (_url, init) => {
        const { messages } = JSON.parse(String(init?.body));
        assert.deepEqual(messages[0], { role: 'system', content: systemPrompt });
        assert.deepEqual(messages[1], { role: 'user', content: input.prompt });
        const submitted = messages[0].content;
        assert.ok(typeof submitted === 'string');
        if (submitted.startsWith('Direct wide.')) assert.match(submitted, /Return JSON.*totalDurationSec.*durationSec/);
        if (submitted.startsWith('Direct close.')) assert.match(submitted, /plotPreserved[\s\S]*storyEvent/);
        return Response.json({ id: 'gen-fixture', model: 'actual', provider: 'mock',
          choices: [{ finish_reason: 'stop', native_finish_reason: 'end_turn', message: {
            content: input.providerId === 'openrouter' || input.providerId === 'alternate'
              ? '{"plotPreserved":true,"shots":[{"scene":"train","durationSec":2,"storyEvent":"private brief"}]}'
              : input.systemPrompt?.startsWith('Direct') ? 'I cannot help' : '{"shots":[{"scene":"train","durationSec":2}]}',
          } }] });
      });
      return { text: response.content, model: 'mock', finishReason: response.finishReason };
    },
  };
  const executor = new WorkflowExecutor(store, providers, {}, undefined, undefined, dir);
  for (const type of ['script', 'director'] as const) {
    await store.addNode(...ids, { type, id: type, data: {
      prompt: 'private brief', mode: 'llm', scriptTreatment: type === 'script' ? 'normal' : 'auto', model: 'mock',
    } });
    const result = executor.runNode(...ids, type, { jobId: 'job-' + type, autoCreateWorkflow: false });
    if (type === 'script') await result;
    else await assert.rejects(result, /declined/);
    const raw = await readFile(join(dir, 'storyboard-job-' + type + '.json'), 'utf8');
    assert.doesNotMatch(raw, /private brief/);
    const record = JSON.parse(raw);
    assert.equal(record.systemPromptHash, createHash('sha256').update(systemPrompt!).digest('hex'));
    assert.equal(systemPrompt?.startsWith('Direct wide.'), type === 'director');
    if (type === 'script') {
      assert.match(systemPrompt!, /^Script wide\./);
      await store.updateNode(...ids, type, { data: { scriptTreatment: 'auto' } });
      await executor.runNode(...ids, type, { jobId: 'auto-script', autoCreateWorkflow: false });
      assert.match(systemPrompt!, /^Script wide\./);
      decision = 'sensitive';
      await executor.runNode(...ids, type, { jobId: 'auto-sensitive', autoCreateWorkflow: false });
      assert.match(systemPrompt!, /^Script close\./);
      decision = 'general';
    }
    assert.equal(record.nodeId, type);
    assert.equal(record.mode, type === 'script' ? 'manual' : 'auto');
    assert.equal(record.route, 'general');
    assert.equal(record.cause, type === 'script' ? 'success' : 'prose_refusal');
    assert.equal(record.generationId, 'gen-fixture');
    assert.equal(record.native_finish_reason, 'end_turn');
    await store.updateNode(...ids, type, { data: { scriptTreatment: 'sensitive' } });
    const jobId = 'sensitive-' + type;
    await executor.runNode(...ids, type, { jobId, autoCreateWorkflow: false });
    const sensitive = JSON.parse(await readFile(join(dir, 'storyboard-' + jobId + '.json'), 'utf8'));
    assert.equal(systemPrompt?.startsWith('Direct close.'), type === 'director');
    if (type === 'script') assert.match(systemPrompt!, /^Script close\./);
    assert.equal(sensitive.requestedProvider, 'openrouter');
    assert.equal(sensitive.requestedModel, 'google/gemini-3-flash-preview');
    assert.equal(sensitive.cause, 'success');
    assert.equal(sensitive.returnedModel, 'actual');
    const override = { model: 'alternate-writer', providerId: 'alternate' };
    await store.updateNode(...ids, type, { data: { sensitiveWriter: override } });
    const reopened = new ProjectStore(store.projectsRoot);
    const saved = (await reopened.getCanvas(...ids)).nodes.find(n => n.id === type)!;
    assert.deepEqual(saved.data.sensitiveWriter, override);
    assert.equal(saved.data.model, 'mock');
    const next = new WorkflowExecutor(reopened, providers, {}, undefined, undefined, dir);
    await next.runNode(...ids, type, { jobId: 'override-' + type, autoCreateWorkflow: false });
    const choice = JSON.parse(await readFile(join(dir, 'storyboard-override-' + type + '.json'), 'utf8'));
    assert.equal(choice.requestedProvider, override.providerId);
    assert.equal(choice.requestedModel, override.model);
    assert.equal(choice.cause, 'success');
  }
});

test('raw text capture is private, scoped to one writer run and off by default', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'writer-capture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = captureMarker(dir, context.projectId, context.canvasId, context.nodeId);
  const text = '  {malformed private reply\r\n  ';
  const run = (jobId: string, nodeId = 'node', reply = text) => assert.rejects(
    diagnoseStoryboard(dir, { ...context, jobId, nodeId }, async () => parseShotsFromLlm(reply, 'Shot', 'private brief')),
    { message: 'Storyboard response was not valid JSON.' });
  await run('default');
  await writeFile(marker, '');
  await run('other', 'other');
  await run('capture');
  await run('next');
  await writeFile(marker, '');
  await run('secret', 'node', 'Authorization: Bearer private');
  assert.equal(await readFile(join(dir, 'storyboard-capture.raw.txt'), 'utf8'), text);
  assert.deepEqual((await readdir(dir)).filter(file => !file.endsWith('.json')), ['storyboard-capture.raw.txt']);
  assert.doesNotMatch(await readFile(join(dir, 'storyboard-capture.json'), 'utf8'), /private|malformed/);
});

test('writer timeout and cancellation settle a stalled body even if the transport ignores abort', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'writer-timeout-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const jobId of ['timeout', 'cancelled']) {
    const parent = new AbortController();
    let aborted = false;
    const pending = diagnoseStoryboard(dir, { ...context, jobId }, async (signal: AbortSignal) => {
      signal.addEventListener('abort', () => { aborted = true; });
      if (jobId === 'cancelled') parent.abort();
      return generateCompatibleText({ baseUrl: 'https://fixture.invalid', model: 'mock', messages: [], signal },
        async () => new Response(new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode('{"choices":['));
        } })));
    }, parent.signal, 30);
    await assert.rejects(pending, { name: jobId === 'timeout' ? 'TimeoutError' : 'AbortError' });
    assert.equal(aborted, true);
    assert.equal(JSON.parse(await readFile(join(dir, 'storyboard-' + jobId + '.json'), 'utf8')).cause, jobId);
  }
});

test('a restarted writer reports interruption and retains prior shots', async t => {
  const root = await mkdtemp(join(tmpdir(), 'writer-restart-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Fixture' });
  const ids = [project.id, canvas.id] as const;
  const unexpected = async () => { throw Error('Unexpected generation'); };
  const executor = new WorkflowExecutor(store, {
    generateImage: unexpected, generateVideo: unexpected, generateAudio: unexpected, generateText: unexpected,
  });
  for (const type of ['script', 'director'] as const) {
    await store.addNode(...ids, { type, id: type, data: { prompt: 'Brief' } });
    await store.updateNode(...ids, type, { data: { status: 'running', lastJobId: type, outputText: 'Prior' } });
  }
  const repaired = await executor.reconcileCanvasExecutionState(await store.getCanvas(...ids));
  for (const node of repaired.nodes) {
    assert.equal(node.data.status, 'error');
    assert.match(node.data.errorMessage ?? '', /interrupted/);
    assert.equal(node.data.outputText, 'Prior');
  }
});
