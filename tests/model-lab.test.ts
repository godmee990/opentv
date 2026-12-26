import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { modelLabRoutes } from '../server/model-lab.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { labHistory } from '../server/model-lab-history.ts';

const base = 'https://openrouter.ai/api/v1';
const model = 'demo/a:free';
const messages = [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }, { role: 'user', content: 'three' }];
const input = { model, messages, system: 'test', temperature: 0, top_p: 0, max_tokens: 32 };
const app = modelLabRoutes({ getAgentProviderApiKey: async expected => {
  assert.deepEqual(expected, { id: 'openrouter', kind: 'openai-compatible', baseUrl: base });
  return 'fixture';
} });
const post = (body: unknown) => app.request('/chat', { method: 'POST', body: JSON.stringify(body) });

test('local chats survive reopening, search answers and reject stale writes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'model-lab-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const one = { id: crypto.randomUUID(), updated: Date.now(), status: 'stop', question: 'rain', answer: 'MoonLIGHT', effort: 'minimal', model } as const;
  const log = labHistory(root);
  assert.equal(log.writer('a', 0)(one), true);
  assert.equal(log.writer('b', 0)({ ...one, id: crypto.randomUUID(), answer: 'wind' }), true);
  assert.equal(log.writer('a', 0)(one), false);
  assert.equal(log.writer('a', 1)({ ...one, id: crypto.randomUUID(), question: 'second' }), true);
  const reopened = labHistory(root);
  assert.equal(reopened.search('moonlight').length, 1);
  assert.equal(reopened.search('second')[0].title, 'rain');
  assert.equal(reopened.search('second')[0].count, 2);
  assert.equal(reopened.read('a')[0].answer, one.answer);
  reopened.remove('a');
  assert.equal(log.search('').length, 1);
  assert.equal(log.writer('a', 2)(one), false);
});

test('model-specific effort is validated, defaulted and forwarded without other parameters', async t => {
  const calls: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
    if (String(url) === base + '/models') return Response.json({ data: [
      { mandatory: true, supported_efforts: ['high', 'low', 'minimal'] },
      { mandatory: false, supported_efforts: ['high', 'none'] },
      { mandatory: true }, undefined,
    ].map((reasoning, i) => ({ id: String(i), name: 'Test', reasoning, supported_parameters: reasoning ? ['reasoning'] : [],
      architecture: { input_modalities: ['text'], output_modalities: ['text'] } })) });
    calls.push(JSON.parse(String(init.body)).reasoning);
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n');
  });
  const run = async (model: string, effort?: string) => (await post({ model, system: '', messages, effort })).text();
  await run('0'); await run('1'); await run('2'); await run('3'); await run('0', 'high'); await run('1', 'default');
  assert.match(await run('0', 'none'), /unsupported/);
  assert.match(await run('3', 'high'), /unsupported/);
  assert.deepEqual(calls, [{ effort: 'minimal' }, { enabled: false }, undefined, undefined, { effort: 'high' }, undefined]);
});

test('model lab rejects tools, misplaced roles, invalid parameters and oversized history', async () => {
  for (const change of [{ tools: [] }, { baseUrl: 'http://localhost' }, { top_p: -1 }, { temperature: 3 },
    { max_tokens: 0 }, { messages: messages.slice(1) }, { messages: [{ role: 'system', content: 'a' }] },
    { messages: Array(103).fill(messages[0]) }]) {
    assert.equal((await post({ ...input, ...change })).status, 400);
  }
});

test('model lab lists text models, forwards explicit zeros, omits defaults and bounds errors', async t => {
  const requests: unknown[] = [];
  let status = 200;
  let response = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n';
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
    if (String(url) === base + '/models') return Response.json({ data: ['text', 'image'].map(type => ({
      id: model, name: 'Demo', pricing: { prompt: '0', completion: '0' },
      architecture: { input_modalities: ['text'], output_modalities: [type] },
      supported_parameters: ['temperature', 'top_p', 'max_tokens'],
    })) });
    assert.equal(String(url), base + '/chat/completions');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture');
    requests.push(JSON.parse(String(init.body)));
    return new Response(status === 200 ? response : '{"error":"SECRET"}', { status });
  });
  const catalog = await (await app.request('/models')).json();
  assert.equal(catalog.models.length, 1);
  assert.equal(catalog.models[0].free, true);
  const events = (await (await post(input)).text()).trim().split('\n').map(row => JSON.parse(row));
  assert.deepEqual(events[0], { delta: 'ok' });
  assert.equal(events[1].done, true);
  assert.equal(events[1].diagnostics.parameters.temperature, 0);
  await (await post({ model, messages, system: '' })).text();
  assert.deepEqual(requests, [
    { model, messages: [{ role: 'system', content: 'test' }, ...messages], stream: true,
      temperature: 0, top_p: 0, max_tokens: 32, provider: { allow_fallbacks: false, require_parameters: true } },
    { model, messages, stream: true, provider: { allow_fallbacks: false } },
  ]);
  assert.deepEqual(await (await post({ ...input, model: 'unknown' })).json(), { error: 'unavailable' });
  assert.equal(requests.length, 2);
  response = 'data: [DONE]\n';
  assert.equal((await (await post(input)).json()).error, 'empty');
  response = 'data: {"error":{"code":429,"message":"SECRET"}}\n';
  assert.equal((await (await post(input)).json()).error, 'rate');
  for (const [code, error] of [[401, 'auth'], [402, 'credits'], [429, 'rate'], [500, 'network']] as const) {
    status = code;
    assert.equal((await (await post(input)).json()).error, error);
  }
});

test('premature EOF preserves the visible answer exactly once after reopening', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lab-eof-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const routes = modelLabRoutes({ getAgentProviderApiKey: async () => 'fixture' }, root);
  const sessionId = crypto.randomUUID();
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => String(url) === base + '/models'
    ? Response.json({ data: [{ id: model, name: 'Demo',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] })
    : new Response('data: {"choices":[{"delta":{"content":"partial","reasoning":"PRIVATE"}}]}\n'));
  const response = await routes.request('/chat', { method: 'POST',
    body: JSON.stringify({ sessionId, model, messages: messages.slice(0, 1), system: '' }) });
  const events = await response.text();
  assert.match(events, /partial/);
  assert.match(events, /interrupted/);
  const turns = labHistory(root).read(sessionId);
  assert.deepEqual(turns.map(turn => turn.answer), ['partial']);
  assert.equal(turns[0].status, 'interrupted');
  assert.doesNotMatch(events + JSON.stringify(turns), /PRIVATE/);
});

test('legacy rows survive migration and late writes cannot replace or resurrect replies', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lab-old-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new DatabaseSync(join(root, '.model-lab.sqlite'));
  db.exec("CREATE TABLE turns(seq INTEGER PRIMARY KEY,session TEXT,updated INTEGER,question TEXT,answer TEXT,model TEXT,effort TEXT);" +
    "INSERT INTO turns VALUES(1,'chat',3,'q','a','demo',NULL)");
  db.close();
  const log = labHistory(root);
  assert.equal(log.read('chat')[0].status, 'stop');
  const turn = { id: crypto.randomUUID(), updated: 4, question: 'new', answer: 'fragment', model, status: 'interrupted' } as const;
  const save = log.writer('chat', 1);
  assert.ok(save(turn));
  assert.equal(log.writer('chat', 2)({ ...turn, answer: 'duplicate' }), false);
  assert.equal(log.writer('chat', 1)({ ...turn, id: crypto.randomUUID() }), false);
  assert.equal(log.search('fragment')[0].unfinished, 1);
  assert.ok(save({ ...turn, answer: 'complete', status: 'stop' }));
  assert.deepEqual(log.read('chat').map(row => row.answer), ['a', 'complete']);
  assert.equal(log.search('complete')[0].unfinished, 0);
  log.remove('chat');
  assert.equal(save(turn), false);
  assert.equal(log.writer('chat', 0)(turn), false);
  assert.deepEqual(log.read('chat'), []);
});

test('lab distinguishes stream endings, redacts provider errors and reports failed saves', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lab-status-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const provider = { getAgentProviderApiKey: async () => 'fixture' };
  const routes = modelLabRoutes(provider, root);
  let upstream: Response;
  t.mock.method(globalThis, 'fetch', async (url: URL | string) => String(url) === base + '/models'
    ? Response.json({ data: [{ id: model, name: 'Demo',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] })
    : upstream);
  const send = (sessionId: string, app = routes, signal?: AbortSignal) => app.request('/chat', {
    method: 'POST', signal, body: JSON.stringify({ sessionId, model, messages: messages.slice(0, 1), system: '' }),
  });
  const frame = (content: string, finish_reason?: string) =>
    'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + '\n\n';
  for (const [status, tail] of [
    ['stop', frame('', 'stop')], ['done', 'data: [DONE]'], ['length', frame('', 'length')],
    ['content_filter', frame('', 'content_filter')], ['error', frame('', 'error')],
    ['rate', 'data: {"error":{"code":429,"message":"PRIVATE"}}'],
    ['interrupted', frame('', 'PRIVATE')],
  ]) {
    const id = crypto.randomUUID();
    upstream = new Response(frame('a') + frame('b') + tail);
    const events = await (await send(id)).text();
    assert.doesNotMatch(events, /PRIVATE/);
    const rows = labHistory(root).read(id);
    assert.deepEqual(rows.map(row => [row.answer, row.status]), [['ab', status]]);
  }
  const id = crypto.randomUUID();
  upstream = new Response(frame('', 'content_filter'));
  assert.equal((await (await send(id)).json()).error, 'content_filter');
  assert.deepEqual(labHistory(root).read(id), []);
  upstream = new Response(frame('keep', 'length'));
  const failed = await (await send(id, modelLabRoutes(provider, join(root, 'missing')))).text();
  assert.match(failed, /keep/);
  assert.match(failed, /"unsaved":true/);
  for (const status of ['stopped', 'network', 'timeout']) {
    const session = crypto.randomUUID();
    const abort = new AbortController();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    upstream = new Response(new ReadableStream({ start(controller) { stream = controller; } }));
    const response = await send(session, routes, abort.signal);
    const reader = response.body!.getReader();
    const push = (text: string) => stream.enqueue(new TextEncoder().encode(frame(text)));
    push('first');
    await reader.read();
    assert.equal(labHistory(root).read(session)[0].answer, 'first');
    push(' second');
    await reader.read();
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(labHistory(root).read(session)[0].answer, 'first second');
    push(' third');
    await reader.read();
    if (status === 'stopped') { abort.abort(); stream.close(); }
    else stream.error(new DOMException('PRIVATE', status === 'timeout' ? 'TimeoutError' : 'NetworkError'));
    await reader.read();
    assert.deepEqual(labHistory(root).read(session).map(row => [row.answer, row.status]), [['first second third', status]]);
  }
});
