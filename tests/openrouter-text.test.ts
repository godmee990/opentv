import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftRoutes } from '../server/lora-draft.ts';
import { modelLabRoutes } from '../server/model-lab.ts';
import { suggestionModel as model } from '../shared/lora.ts';

const provider = { getAgentProviderApiKey: async () => 'fixture' };
const prompt = 'Lake';
const cases = [
  ['content_policy_violation', 'moderation'], ['refusal', 'refusal'], ['permission_denied', 'permission'],
  ['guardrail', 'guardrail'], ['openrouter_key_limit', 'keyLimit'], ['openrouter_workspace_budget', 'workspace'],
  ['openrouter_guardrail_budget', 'guardrailBudget'], ['unrecognized', 'forbidden'],
] as const;
for (const lab of [false, true]) {
  const app = lab ? modelLabRoutes(provider) : draftRoutes(provider, '');
  const send = async () => {
    const body = lab ? { model, messages: [{ role: 'user', content: prompt }], system: '', max_tokens: 1400 } : { prompt };
    const response = await app.request(lab ? '/chat' : '/suggest', { method: 'POST', body: JSON.stringify(body) });
    return (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  };
  test((lab ? 'lab' : 'shot') + ' preserves only verified OpenRouter diagnostics', async t => {
    let reply: Response;
    const calls: RequestInit[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
      if (String(url).endsWith('/models')) return Response.json({ data: [{ id: model, name: 'Test',
        supported_parameters: ['max_tokens'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
      calls.push(init);
      return reply;
    });
    for (const [type, reason] of cases) {
      const field = type.startsWith('openrouter_') ? 'limit_source' : 'error_type';
      const error = { code: 403, message: 'Bearer PRIVATE', metadata: { [field]: type, raw: 'PRIVATE',
        provider_name: 'Google', flagged_input: 'PRIVATE', provider_code: 'sk-PRIVATE' } };
      reply = Response.json({ error }, { status: 403, headers: { 'x-request-id': 'req-123abc' } });
      const [result] = await send();
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE|fixture|Lake|unrecognized/);
      assert.equal(result.diagnostics?.reason, reason, type);
      assert.equal(result.diagnostics.http, 403);
      assert.equal(result.diagnostics.code, 403);
      assert.equal(result.diagnostics.requestId, 'req-123abc');
      assert.equal(result.diagnostics.provider, 'Google');
      assert.notEqual(result.error, 'auth');
    }
    reply = new Response('<html>PRIVATE</html>', { status: 403 });
    const [html] = await send();
    assert.equal(html.diagnostics.reason, 'forbidden');
    assert.equal(html.diagnostics.requestId, undefined);
    reply = Response.json({ error: { message: 'API key expired' } }, { status: 401 });
    assert.equal((await send())[0].diagnostics.reason, 'expired');
    const failure = { id: 'gen-sk-PRIVATE', model: 'sk-PRIVATE', provider: 'Bearer PRIVATE',
      error: { code: 403, metadata: { error_type: 'permission_denied', provider_name: 'PRIVATE' } } };
    reply = lab ? new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: ' + JSON.stringify(failure))
      : Response.json(failure);
    const events = await send();
    if (lab) assert.equal(events[0].delta, 'partial');
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
    assert.equal(events.at(-1).diagnostics.http, 200);
    assert.equal(events.at(-1).diagnostics.reason, 'permission');
    const refused = { model, choices: [{ finish_reason: 'stop', [lab ? 'delta' : 'message']: { refusal: 'PRIVATE' } }] };
    reply = lab ? new Response('data: ' + JSON.stringify(refused)) : Response.json(refused);
    assert.equal((await send())[0].diagnostics.reason, 'refusal');
    reply = Response.json({ error: { code: 403, message: 'PRIVATE' } });
    assert.equal((await send())[0].diagnostics.reason, 'forbidden');
    reply = new Response('x'.repeat(100000), { status: 403 });
    assert.equal((await send())[0].diagnostics.reason, 'forbidden');
    const success = { model, id: 'gen-123456789-abcdef', provider: 'Google', usage: { cost: 0.001 },
      choices: [{ finish_reason: 'stop', [lab ? 'delta' : 'message']: { content: 'OK' } }] };
    reply = lab ? new Response('data: ' + JSON.stringify(success)) : Response.json(success);
    const { diagnostics } = (await send()).at(-1);
    assert.equal(diagnostics.generationId, success.id);
    assert.equal(diagnostics.cost, success.usage.cost);
    const { messages, model: requested, ...params } = JSON.parse(String(calls.at(-1)?.body));
    assert.equal(requested, diagnostics.model);
    assert.equal(messages.at(-1).content, prompt);
    assert.deepEqual(params, diagnostics.parameters);
    assert.equal(calls.length, cases.length + 7);
    for (const call of calls) {
      const body = JSON.parse(String(call.body));
      assert.equal(body.provider.allow_fallbacks, false);
      assert.equal(body.max_tokens, 1400);
      assert.equal(body.stream, lab);
      assert.equal(call.redirect, 'error');
    }
  });
}
