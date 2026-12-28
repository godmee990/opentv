import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { directorRoutes, directorSettings, directorSystem, writerMessages } from '../server/director-center.ts';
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

test('preset changes are profile scoped, survive old settings writes and leave active instructions alone', async t => {
  const { root, app, post, prompts } = await fixture(t);
  const legacy = { revision: 12, prompts: { ...prompts, shot: 'Legacy shot' } };
  await writeFile(join(root, '.director-center.json'), JSON.stringify(legacy));
  const edit = (body: unknown) => app.request('/presets', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const create = { revision: 0, action: 'create', name: 'Wide   Angle', profile: 'shot', prompt: 'Hold still' };
  for (const invalid of [{ name: ' ' }, { name: '\u200b' }, { name: 'a\t' }, { name: 'a'.repeat(60) + ' ' }, { name: 'a'.repeat(61) }, { prompt: ' ' }, { prompt: '\0' },
    { prompt: 'a'.repeat(8001) }, { profile: 'script' }, { revision: -1 }, { id: 'builtin' }]) {
    assert.equal((await edit({ ...create, ...invalid })).status, 400);
  }
  const first = await (await edit(create)).json();
  const id = first.items[0].id;
  assert.equal(first.revision, 1);
  assert.equal((await edit(create)).status, 409);
  assert.equal((await edit({ ...create, name: ' wide angle ', revision: 1 })).status, 400);
  assert.equal((await edit({ ...create, profile: 'general', revision: 1 })).status, 200);
  for (const op of [{ action: 'delete' }, { action: 'rename', name: 'Other' }, { action: 'update', prompt: 'Other' }]) {
    assert.equal((await edit({ ...op, id, profile: 'general', revision: 2 })).status, 404);
  }
  assert.equal((await edit({ action: 'rename', id, profile: 'shot', revision: 2, name: 'Detail' })).status, 200);
  const updated = await (await edit({ action: 'update', id, profile: 'shot', revision: 3, prompt: 'Pan' })).json();
  assert.deepEqual(updated.items[0], { id, profile: 'shot', name: 'Detail', prompt: 'Pan' });
  assert.equal(directorSettings(root).prompts.shot, 'Legacy shot');
  assert.equal((await post(legacy)).status, 200);
  assert.deepEqual(await (await directorRoutes(root).request('/presets')).json(), updated);
  const remaining = await (await edit({ action: 'delete', id, profile: 'shot', revision: 4 })).json();
  assert.deepEqual(remaining.items, [updated.items[1]]);
  await writeFile(join(root, '.director-presets.json'), '{');
  assert.equal((await app.request('/presets')).status, 500);
  assert.equal((await edit(create)).status, 500);
  assert.equal(directorSettings(root).prompts.shot, 'Legacy shot');
});

test('rejects invalid requests and allows updates at the per-profile limit', async t => {
  const { app, root } = await fixture(t);
  const send = (body: string, type = 'application/json') => app.request('/presets', {
    method: 'POST', headers: { 'Content-Type': type }, body,
  });
  assert.equal((await send('{')).status, 400);
  assert.equal((await send('{}', 'text/plain')).status, 415);
  assert.equal((await send('x'.repeat(165000))).status, 413);
  const items = ['shot', 'general', 'sensitive'].flatMap(profile => Array.from({ length: 50 }, (_, i) => ({
    id: randomUUID(), profile, name: String(i), prompt: 'Wide',
  })));
  const path = join(root, '.director-presets.json');
  await writeFile(path, JSON.stringify({ revision: 8, items }));
  const create = { action: 'create', profile: 'shot', revision: 8, name: 'Extra', prompt: 'Close' };
  assert.deepEqual(await (await send(JSON.stringify(create))).json(), { error: 'limit' });
  const updated = await send(JSON.stringify({ action: 'update', profile: 'shot', revision: 8, id: items[0].id, prompt: 'Close' }));
  assert.equal((await updated.json()).revision, 9);
  items[50].profile = 'shot';
  items[50].name = 'Extra';
  await writeFile(path, JSON.stringify({ revision: 9, items }));
  assert.equal((await app.request('/presets')).status, 500);
});

test('script profiles survive rollback and never rewrite v1 settings or snapshots', async t => {
  const { root, app } = await fixture(t);
  const legacy = JSON.stringify({ revision: 3, prompts: { general: 'one', sensitive: 'two', shot: 'three' } });
  const snapshots = JSON.stringify({ revision: 6, items: ['general', 'sensitive', 'shot'].flatMap(profile =>
    ['one', 'two'].map(name => ({ profile, name, id: randomUUID(), prompt: name }))) });
  await writeFile(join(root, '.director-center.json'), legacy);
  await writeFile(join(root, '.director-presets.json'), snapshots);
  const send = (body: unknown, path = '/scripts') => app.request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const stock = await (await app.request('/scripts')).json();
  assert.match(stock.prompts.general, /铺垫、行动、反应/);
  assert.match(stock.prompts.sensitive, /忠实改编.+非露骨/);
  assert.notEqual(stock.prompts.sensitive, stock.prompts.general);
  assert.deepEqual(stock.prompts, stock.defaults);
  for (const route of ['general', 'sensitive'] as const) {
    const writing = { route, prompt: 'Scene', guidance: '\nTiming' };
    assert.equal(writerMessages(root, false, writing).systemPrompt, stock.defaults[route] + writing.guidance);
    assert.equal(writerMessages('', false, writing).systemPrompt, '你是专业短剧与漫剧分镜编剧。只输出合法 JSON，不要多余解释。\nTiming');
  }
  const prompts = { general: 'Light', sensitive: 'Shade' };
  assert.equal((await send({ revision: 0, prompts: { ...prompts, general: '' } })).status, 400);
  assert.equal((await send({ revision: 0, prompts })).status, 200);
  assert.equal((await send({ revision: 0, prompts })).status, 409);
  const preset = { revision: 0, profile: 'general', action: 'create', name: 'one', prompt: prompts.general };
  const created = await (await send(preset, '/scripts/presets')).json();
  assert.equal(created.items.length, 1);
  assert.equal((await send(preset, '/scripts/presets')).status, 409);
  assert.equal(await readFile(join(root, '.director-center.json'), 'utf8'), legacy);
  assert.equal(await readFile(join(root, '.director-presets.json'), 'utf8'), snapshots);
  assert.equal((await send(JSON.parse(legacy), '/')).status, 200);
  assert.deepEqual((await (await directorRoutes(root).request('/scripts')).json()).prompts, prompts);
  assert.equal((await (await app.request('/presets')).json()).items.length, 6);
});
