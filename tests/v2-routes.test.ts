import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { v2Routes } from '../server/v2/routes.ts';
import { h3Payload } from '../server/v2/local-h3.ts';
import { settingsStore } from '../server/v2/settings.ts';

test('v2 routes test the saved model, resolve the trace and diagnose H3 independently', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-routes-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const config = settingsStore(dir).read().localH3;
  assert.equal(h3Payload(Object.assign({}, config, { prompt_provider: 'other' }), 'scene').prompt_provider, 'none');
  const api = v2Routes(dir, async url => {
    switch (new URL(String(url)).pathname) {
      case '/api/ref2va': return Response.json({ origin: new URL(config.comfyUrl).origin });
      case '/object_info': return Response.json({ MiniMaxH3ReferencePack: {} });
      case '/models/loras': return Response.json(['a.safetensors']);
      case '/api/v1/models': return Response.json({ data: [{ id: 'example' }] });
      case '/api/v1/chat/completions': return Response.json({ choices: [{ message: { content: 'OK' } }] });
      default: throw new Error('Unexpected route');
    }
  });
  const put = (body: unknown) => api.request('/settings', { method: 'PUT', body: JSON.stringify(body) });
  assert.equal((await put({ localH3: { promptProvider: 'other' } })).status, 400);
  await put({ openrouter: { apiKey: 'synthetic-api-key', defaultModel: 'example' } });
  assert.doesNotMatch(await (await api.request('/settings')).text(), /synthetic-api-key/);
  assert.deepEqual(await (await api.request('/openrouter/models')).json(), { models: ['example'] });
  const post = { method: 'POST' };
  const result = await (await api.request('/openrouter/test', post)).json();
  const record = await (await api.request('/llm-logs/' + result.traceId)).json();
  assert.equal(record.model, 'example');
  assert.equal(record.rawResponse.text, 'OK');
  assert.equal((await (await api.request('/llm-logs')).json()).items[0].traceId, result.traceId);
  assert.equal((await api.request('/llm-logs/unknown')).status, 404);
  const health = await (await api.request('/h3/health', post)).json();
  assert.deepEqual(health.loras, ['a.safetensors']);
  assert.equal(health.ok, false);
  assert.deepEqual(health.checks.filter((c: { ok: boolean }) => !c.ok).map((c: { name: string }) => c.name),
    ['185 · MiniMaxH3ReferenceToVideo']);
});
