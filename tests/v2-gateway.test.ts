import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { auditStore } from '../server/v2/llm-audit-store.ts';
import { callOpenRouter } from '../server/v2/llm-gateway.ts';
import { settingsStore } from '../server/v2/settings.ts';
import type { LlmCall } from '../shared/v2/types.ts';

test('v2 calls persist redacted details, HTTP failures, refusals and timeouts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-audit-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const audit = auditStore(dir);
  const apiKey = 'synthetic-private';
  const config = { ...settingsStore(dir).read().openrouter, apiKey, maxRetries: 0 };
  const call: LlmCall = {
    entryPoint: 'director.plan', promptSlotId: 'slot', model: 'fixture',
    params: { maxTokens: 12, extra: { token: 'hidden' } },
    messages: [{ role: 'system', text: 'Plan the scene' }, { role: 'user', text: 'data:image/png;base64,AAAA ' + apiKey,
      attachments: [{ kind: 'image', name: 'hero.png', byteSize: 3 }] }],
  };
  const send = (mock: typeof fetch) => callOpenRouter(config, audit, call, mock);
  const result = await send(async (_, init) => {
    assert.equal(JSON.parse(String(init?.body)).max_tokens, 12);
    return Response.json({ choices: [{ message: { content: 'Sunset' }, finish_reason: 'stop' }], usage: { total_tokens: 9 } });
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.messages[1].attachments?.[0].name, 'hero.png');
  assert.equal(result.rawResponse?.usage?.total_tokens, 9);
  assert.deepEqual(auditStore(dir).get(result.traceId), result);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private|AAAA|hidden/);
  for (const status of [401, 403]) {
    const error = await send(async () => Response.json({ error: { code: status, message: 'denied ' + apiKey } }, { status }));
    assert.equal(error.httpStatus, status);
    assert.match(error.upstreamError?.rawBodyExcerpt ?? '', /denied/);
    assert.doesNotMatch(JSON.stringify(audit.get(error.traceId)), /synthetic-private/);
  }
  const refusal = await send(async () => Response.json({ choices: [{ message: { refusal: 'No' } }] }));
  assert.equal(refusal.status, 'refused');
  const timeout = await send(async () => { throw new DOMException('timeout', 'TimeoutError'); });
  assert.equal(audit.get(timeout.traceId)?.upstreamError?.code, 'timeout');
  const network = await send(async () => { throw new Error('Bearer something'); });
  assert.equal(network.upstreamError?.code, 'network');
  assert.doesNotMatch(JSON.stringify(network), /something/);
  const filters = { entryPoint: 'director.plan', model: 'fixture', status: 'ok', promptSlotId: 'slot', q: 'sunset' };
  assert.equal(audit.list(filters).items[0].traceId, result.traceId);
  for (const key of Object.keys(filters)) assert.equal(audit.list({ ...filters, [key]: 'absent' }).items.length, 0);
  assert.equal(audit.list({ q: 'scene' }).items.length, 6);
  assert.equal(audit.list({ q: 'denied' }).items.length, 2);
  assert.equal(audit.list({ offset: '1', limit: '1' }).items[0].traceId, timeout.traceId);
});

test('interrupted HTTP 200 completions retry within budget and audit only the final outcome', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-interrupt-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const audit = auditStore(dir);
  const config = { ...settingsStore(dir).read().openrouter, apiKey: 'private-key', maxRetries: 1 };
  const call: LlmCall = { entryPoint: 'director.plan', model: 'fixture', promptSlotId: 'slot', params: {}, messages: [] };
  let attempts = 0;
  const interrupted = () => {
    attempts++;
    return Response.json({ choices: [{ finish_reason: 'error', message: { content: '{"partial":"private-key' } }],
      usage: { completion_tokens: 0 } });
  };
  const failed = await callOpenRouter(config, audit, call, async () => interrupted());
  assert.equal(attempts, 2);
  assert.equal(failed.status, 'error');
  assert.equal(failed.upstreamError?.code, 'stream_error');
  assert.match(failed.upstreamError?.rawBodyExcerpt ?? '', /partial/);
  assert.equal(failed.rawResponse?.finishReason, 'error');
  assert.equal(failed.rawResponse?.text, '{"partial":"[redacted]');
  assert.doesNotMatch(JSON.stringify(audit.get(failed.traceId)), /private-key/);
  const ok = await callOpenRouter(config, audit, call, async () => attempts === 2 ? interrupted()
    : Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'complete' } }] }));
  assert.equal(ok.status, 'ok');
  assert.equal(ok.rawResponse?.text, 'complete');
  assert.equal(ok.upstreamError, null);
});
