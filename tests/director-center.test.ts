import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { directorRoutes, directorSettings, directorSystem } from '../server/director-center.ts';
import { draftRoutes } from '../server/lora-draft.ts';
import { shotSystem, suggestionModel } from '../shared/lora.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'director-center-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = directorRoutes(root);
  const post = (body: unknown) => app.request('/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const { revision, prompts } = directorSettings(root);
  return { root, app, post, revision, prompts };
}

test('local settings persist across restarts, reject stale writes and restore each prompt independently', async t => {
  const { root, app, post, prompts, revision } = await fixture(t);
  assert.equal((await app.request('/')).headers.get('cache-control'), 'no-store');
  assert.equal(prompts.shot, shotSystem);
  assert.equal(existsSync(join(root, '.director-center.json')), false);
  for (const shot of ['   ', 'x'.repeat(8001), '\0', 42]) {
    assert.equal((await post({ prompts: { ...prompts, shot }, revision })).status, 400);
  }
  const next = { shot: 'Slow push', general: 'Wide frame', sensitive: 'Close up' };
  assert.equal((await post({ revision, prompts: next })).status, 200);
  assert.equal((await post({ revision, prompts })).status, 409);
  const reopened = await directorRoutes(root).request('/');
  assert.deepEqual((await reopened.json()).prompts, next);
  assert.match(directorSystem(root, 'general', '\nTiming'), /^Wide frame.*Return JSON.*\nTiming$/);
  assert.equal(directorSystem(root, 'sensitive', '\nTiming'), 'Close up\nTiming');
  assert.equal((await post({ revision: 1, prompts: { ...next, shot: prompts.shot } })).status, 200);
  assert.deepEqual(directorSettings(root).prompts, { ...next, shot: shotSystem });
  await writeFile(join(root, '.director-center.json'), '{');
  assert.equal((await app.request('/')).status, 500);
  assert.equal((await post({ revision: 0, prompts })).status, 500);
});

test('a quick test sends the saved system separately, preserves references and snapshots the request even on denial', async t => {
  const { root, post, prompts } = await fixture(t);
  const app = draftRoutes({ getAgentProviderApiKey: async () => 'fixture' }, root);
  const prompt = '@[male] unfolds a map.';
  const suggest = () => app.request('/suggest', { method: 'POST', body: JSON.stringify({ prompt, showDenial: true }) });
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: suggestionModel, name: 'Test',
      supported_parameters: ['max_tokens'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
    sent.push(JSON.parse(String(init.body)).messages);
    if (sent.length === 2) return Response.json({ error: { code: 403 } }, { status: 403 });
    return Response.json({ model: suggestionModel, choices: [{ finish_reason: 'stop',
      message: { content: sent.length === 3 ? 'No reference' : prompt } }] });
  });
  const shot = 'Use soft side light.';
  await post({ revision: 0, prompts: { ...prompts, shot } });
  assert.equal(sent.length, 0);
  const first = await (await suggest()).json();
  assert.equal(first.suggestion, prompt);
  assert.equal(first.system, shot);
  const denied = await (await suggest()).json();
  assert.equal(denied.system, shot);
  assert.equal(denied.diagnostics.http, 403);
  assert.equal((await (await suggest()).json()).error, 'invalid');
  await post({ revision: 1, prompts });
  assert.equal((await suggest()).status, 200);
  assert.deepEqual(sent, [shot, shot, shot, shotSystem].map(content => [
    { role: 'system', content }, { role: 'user', content: prompt },
  ]));
});
