import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelLabRoutes } from '../server/model-lab.ts';

const base = 'https://openrouter.ai/api/v1';
const model = 'demo/a:free';
const messages = [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }, { role: 'user', content: 'three' }];
const input = { model, messages, system: 'test', temperature: 0, top_p: 0, max_tokens: 32 };
const app = modelLabRoutes({ getAgentProviderApiKey: async expected => {
  assert.deepEqual(expected, { id: 'openrouter', kind: 'openai-compatible', baseUrl: base });
  return 'fixture';
} });
const post = (body: unknown) => app.request('/chat', { method: 'POST', body: JSON.stringify(body) });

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
  assert.equal(await (await post(input)).text(), '{"delta":"ok"}\n{"done":true}\n');
  await (await post({ model, messages, system: '' })).text();
  assert.deepEqual(requests, [
    { model, messages: [{ role: 'system', content: 'test' }, ...messages], stream: true,
      temperature: 0, top_p: 0, max_tokens: 32, provider: { require_parameters: true } },
    { model, messages, stream: true },
  ]);
  assert.deepEqual(await (await post({ ...input, model: 'unknown' })).json(), { error: 'unavailable' });
  assert.equal(requests.length, 2);
  response = 'data: [DONE]\n';
  assert.deepEqual(await (await post(input)).json(), { error: 'empty' });
  response = 'data: {"error":{"code":429,"message":"SECRET"}}\n';
  assert.deepEqual(await (await post(input)).json(), { error: 'rate' });
  for (const [code, error] of [[401, 'auth'], [402, 'credits'], [429, 'rate'], [500, 'network']] as const) {
    status = code;
    assert.deepEqual(await (await post(input)).json(), { error });
  }
});
