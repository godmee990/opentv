import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateByokText } from '../server/providers/compatible.ts';
import { draftRoutes } from '../server/lora-draft.ts';
import { modelLabRoutes } from '../server/model-lab.ts';
import { suggestionModel as model } from '../shared/lora.ts';

test('ordinary compatible providers keep their headers and error handling', async t => {
  let sent: Headers | undefined;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    sent = new Headers(init.headers);
    return Response.json({ error: { code: 403 } }, { status: 403 });
  });
  await assert.rejects(generateByokText({ baseUrl: 'https://example.invalid/v1', apiKey: 'fixture', model: 'example',
    messages: [{ role: 'user', content: 'Hello' }],
    httpError: (status, body) => new Error(JSON.stringify({ status, body })),
  }), /"status":403,"body":\{"error":\{"code":403/);
  assert.equal(sent?.has('X-OpenRouter-Experimental-Metadata'), false);
});

const provider = { getAgentProviderApiKey: async () => 'fixture' };
const prompt = 'Lake';
test('only opted-in shot details show a safe upstream HTTP 403 message', async t => {
  const app = draftRoutes({ getAgentProviderApiKey: async () => 'trial' }, '');
  const denial = 'Access requires  additional approval from your organization.';
  let message = denial;
  let status = 403;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: model, name: 'Test',
      supported_parameters: ['max_tokens'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
    calls++;
    assert.equal(JSON.parse(String(init.body)).showDenial, undefined);
    return Response.json({ error: { code: 403, message, metadata: { provider_name: 'Google', note: 'Hidden note' } } }, { status });
  });
  async function send(showDenial?: true) {
    const response = await app.request('/suggest', { method: 'POST',
      body: JSON.stringify({ prompt: 'Lake sunset, amber lanterns, preview', showDenial }) });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    assert.doesNotMatch(JSON.stringify(result), /Hidden note/);
    assert.doesNotMatch(JSON.stringify(result.diagnostics), /approval/);
    return result;
  }
  assert.equal((await send()).upstreamMessage, undefined);
  const result = await send(true);
  assert.equal(calls, 2);
  assert.equal(result.diagnostics.reason, 'forbidden');
  assert.equal(result.diagnostics.provider, 'Google');
  assert.equal(result.upstreamMessage, 'Access requires additional approval from your organization.');
  for (const text of [
    'Bearer abcd', 'Basic Zm9v', 'api key fixture', 'fixture', 'FIxTuRe', 'trial', 'TRIAL', 'sk-or-v1-secret', 'Token is secret',
    'password hidden', 'Cookie session', 'secret access', 'access_token=private', 'john@example.org', 'John Smith',
    'https://example.org', 'example.com', '127.0.0.1', 'req-123abc', '123 Main Street', 'project id abc',
    'amber', 'LANTERNS', 'preview', 'PREVIEW', 'pre view', 'La ke', 'camera movement', 'prompt text', '"unknown"', '<a>', '[open](link)',
    '{"error":"bad"}', 'error\nAuthorization', '\u202ehidden', 'A'.repeat(300),
  ]) {
    message = 'Access denied for ' + text;
    assert.equal((await send(true)).upstreamMessage, undefined, text);
  }
  message = 'This request was blocked by a safety filter.';
  const blocked = await send(true);
  assert.equal(blocked.diagnostics.reason, 'moderation');
  assert.equal(blocked.upstreamMessage, message);
  message = 'Provider returned error';
  assert.equal((await send(true)).upstreamMessage, message);
  status = 401;
  assert.equal((await send(true)).upstreamMessage, undefined);
});

test('shot details preserve filtered denial fragments without assigning a cause or copying arbitrary text', async t => {
  const app = draftRoutes(provider, '');
  let error: Record<string, unknown>;
  t.mock.method(globalThis, 'fetch', async (url: string) => String(url).endsWith('/models')
    ? Response.json({ data: [{ id: model, name: 'Test', supported_parameters: ['max_tokens'],
      architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] })
    : Response.json({ error }, { status: 403 }));
  async function send(message: string, showDenial = true, metadata = {}, status?: string, type?: string) {
    error = { code: 403, message, metadata: { provider_name: 'Google', ...metadata }, status, type };
    const response = await app.request('/suggest', { method: 'POST', body: JSON.stringify({ prompt, model, showDenial }) });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    assert.equal(result.diagnostics.reason, 'forbidden');
    assert.doesNotMatch(JSON.stringify(result.diagnostics), /moderation|flagged|policy|SAFETY/);
    assert.doesNotMatch(JSON.stringify(result), /Lake|fixture|PRIVATE|Alice|example|123abc|lanterns|not-a-code/i);
    return result;
  }
  for (const [message, pattern] of [
    ['Your request was blocked by our moderation system.', /request was blocked.*moderation/i],
    ["This request was blocked due to the provider's content policy.", /request was blocked.*content policy/i],
    ['The prompt was blocked for safety reasons.', /prompt was blocked.*safety/i],
    ['This request was flagged as potentially violating our content policy.', /request was flagged.*content policy/i],
    ['Your input was flagged: "Lake lanterns" (req-123abc)', /input was flagged/i],
    ['Prompt blocked: PROHIBITED_CONTENT. See https://example.org/PRIVATE', /prompt blocked.*PROHIBITED_CONTENT/i],
    ['content flagged (Alice@example.org) due to unprecedented restrictions', /content flagged/i],
    ['Content is not allowed by this provider: {"raw":"PRIVATE"}', /content is not allowed by this provider/i],
    ['Provider returned error: fixture', /provider returned error/i],
    ['Request not allowed: ' + 'x'.repeat(5000), /request not allowed/i],
    ["Provider rejected the request. It isn't available in your region (id 123abc)", /provider rejected.*region/i],
    ['PROHIBITED_CONTENT', /PROHIBITED_CONTENT/],
  ] as const) {
    const result = await send(message);
    const display = result.upstreamMessage ?? result.denialEvidence?.fragments;
    assert.match(display, pattern, message);
    assert.ok(display.length <= 240);
    if (!result.upstreamMessage && display !== message) assert.match(display, /…/);
  }
  const meta = { reasons: ['SAFETY', 'not-a-code', 'PRIVATE', {}, 'SAFETY', 'content_policy_violation'] };
  const result = await send('Provider returned error', true, meta, 'PERMISSION_DENIED');
  assert.deepEqual(result.denialEvidence, { reasons: ['SAFETY', 'content_policy_violation'], status: 'PERMISSION_DENIED' });
  assert.equal((await send('Prompt blocked', false, meta, 'PERMISSION_DENIED')).denialEvidence, undefined);
  assert.equal((await send('PRIVATE "prompt blocked" https://example.org/moderation', true, {}, 'PRIVATE')).denialEvidence, undefined);
  assert.deepEqual((await send('PRIVATE', true, {}, undefined, 'PERMISSION_DENIED')).denialEvidence, { status: 'PERMISSION_DENIED' });
  assert.equal((await send('sk-policy-secret safety.example.org PRIVATE')).denialEvidence, undefined);
  const flagged = await send('Access denied for additional approval', true, { flagged_input: 'additional approval' });
  assert.equal(flagged.upstreamMessage, undefined);
  assert.doesNotMatch(JSON.stringify(flagged), /additional approval/);
});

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
  test((lab ? 'lab' : 'shot') + ' distinguishes denial evidence from untrusted text', async t => {
    let reply: Response;
    const headers: Headers[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
      if (String(url).endsWith('/models')) return Response.json({ data: [{ id: model, name: 'Test',
        supported_parameters: ['max_tokens'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
      headers.push(new Headers(init.headers));
      return reply;
    });
    const blocked = 'This request was blocked by a safety filter';
    const location = 'User location is not supported for the API use.';
    const nested = { error: { status: 'PERMISSION_DENIED', message: location, code: 403 } };
    const pipeline = (type: string, action: string) => ({ openrouter_metadata: { pipeline: [
      { type, data: { action }, summary: blocked, guardrail_id: 'PRIVATE' },
    ] }, error: { code: 403 } });
    const fixtures = [
      [{ error: { code: 403, message: blocked } }, 'moderation', 'json'],
      [{ error: { type: 'content_filter' } }, 'moderation', 'json'],
      [{ error: { error_type: 'permission_denied' } }, 'permission', 'json'],
      [{ error: { metadata: { provider_error_code: 'content_policy_violation' } } }, 'moderation', 'json'],
      [{ error: { code: 403, message: location } }, 'region', 'json'],
      [{ error: { code: 403, metadata: { raw: JSON.stringify(nested) } } }, 'region', 'json'],
      [{ error: { code: 403, metadata: { raw: nested } } }, 'region', 'json'],
      [{ error: { code: 403, metadata: { reasons: ['PRIVATE'], flagged_input: 'PRIVATE'.repeat(900) } } }, 'moderation', 'json'],
      [{ error: { code: 403, metadata: { error_type: 'permission_denied', raw: nested } } }, 'region', 'json'],
      [{ error: { code: 403, metadata: { provider_code: 'SAFETY' } } }, 'moderation', 'json'],
      [{ error: { code: 403, metadata: { raw: { error: { code: 'content_policy_violation' } } } } }, 'moderation', 'json'],
      [{ id: 'gen-PRIVATE', model: 'user/PRIVATE', error: { code: 403, metadata: { request_id: 'req-PRIVATE' } } }, 'forbidden', 'json'],
      [{ error: { code: 403, metadata: { provider_name: 'Google', raw: { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } } } } }, 'moderation', 'json'],
      [{ error: { code: 403, metadata: { raw: '{"candidates":[{"finishReason":"BLOCKLIST"}]}' } } }, 'moderation', 'json'],
      [{ error: { code: 403, metadata: { raw: { promptFeedback: { blockReason: 'OTHER' }, text: 'SAFETY' } } } }, 'forbidden', 'json'],
      [{ error: { code: 403, metadata: { provider_name: 'Google' } } }, 'forbidden', 'json'],
      [pipeline('guardrail', 'blocked'), 'guardrail', 'json'],
      [pipeline('guardrail', 'allowed'), 'forbidden', 'json'],
      [pipeline('other', 'blocked'), 'forbidden', 'json'],
      [{ error: { code: 403, message: 'PRIVATE ' + blocked, metadata: { raw: 'PRIVATE ' + location } } }, 'forbidden', 'json'],
      [{ error: { code: 403, metadata: { reasons: [], flagged_input: blocked } } }, 'forbidden', 'json'],
      [blocked, 'moderation', 'text'], ['<html>' + blocked, 'forbidden', 'html'],
      ['{"error":', 'forbidden', 'invalid'], ['', 'forbidden', 'empty'],
      [JSON.stringify({ error: { message: blocked, extra: 'x'.repeat(70000) } }), 'forbidden', 'oversize'],
    ] as const;
    for (const [body, reason, kind] of fixtures) {
      reply = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 403,
        headers: { 'cf-ray': 'abc123456789abcd-SJC', 'x-openrouter-request-id': 'req-123abc', 'x-request-id': 'req-sk-PRIVATE' } });
      const [result] = await send();
      const d = result.diagnostics;
      assert.equal(d.reason, reason);
      assert.equal(d.bodyKind, kind);
      assert.equal(d.phase, 'http');
      assert.equal(d.ray, 'abc123456789abcd-SJC');
      assert.equal(d.requestId, 'req-123abc');
      assert.equal(new Date(d.at).toISOString(), d.at);
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE|fixture|Lake|safety filter|User location|guardrail_id/);
    }
    reply = Response.json({ error: { code: 403, message: 'PRIVATE', metadata: { provider_name: 'Google',
      raw: JSON.stringify({ ...nested, promptFeedback: { blockReason: 'PROHIBITED_CONTENT', extra: 'PRIVATE' } }),
    } } }, { status: 403 });
    const [{ diagnostics }] = await send();
    assert.equal(diagnostics.hasMessage, true);
    assert.equal(diagnostics.rawKind, 'json');
    assert.equal(diagnostics.providerStatus, 'PERMISSION_DENIED');
    assert.equal(diagnostics.blockReason, 'PROHIBITED_CONTENT');
    assert.equal(diagnostics.reason, 'moderation');
    assert.doesNotMatch(JSON.stringify(diagnostics), /PRIVATE|User location/);
    let cancelled = false;
    reply = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(70000)); },
      cancel() { cancelled = true; },
    }), { status: 403, headers: { 'cf-ray': 'sk-PRIVATE' } });
    const [large] = await send();
    assert.equal(large.diagnostics.ray, undefined);
    assert.equal(cancelled, true);
    assert.equal(headers.length, fixtures.length + 2);
    for (const h of headers) assert.equal(h.get('X-OpenRouter-Experimental-Metadata'), 'enabled');
  });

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
    assert.equal(events.at(-1).diagnostics.phase, lab ? 'stream' : 'response');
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
