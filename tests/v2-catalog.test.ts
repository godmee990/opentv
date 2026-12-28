import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { syncCatalog } from '../server/v2/catalog.ts';
import { installRoutes } from '../server/v2/install-routes.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { rendering } from '../server/v2/progress.ts';
import { v2Routes } from '../server/v2/routes.ts';
import type { LoraRun } from '../shared/v2/lab.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('additive migration keeps assets, reviews, aliases and the complete read-only catalog', async t => {
  const dir = fixture(t);
  const old = new DatabaseSync(join(dir, 'llm-audit.sqlite'));
  old.exec(`CREATE TABLE v2_loras(id TEXT PRIMARY KEY,record TEXT NOT NULL,
    fileName TEXT GENERATED ALWAYS AS (json_extract(record,'$.fileName')) UNIQUE);
    CREATE TABLE v2_reference_assets(id TEXT PRIMARY KEY,record TEXT NOT NULL);
    INSERT INTO v2_reference_assets VALUES ('photo','{"fileName":"photo.jpg"}');
    INSERT INTO v2_loras VALUES ('kept','{"id":"kept","fileName":"alias.safetensors","displayName":"custom",
    "notes":"keep","triggerWords":"","tags":[]}')`);
  old.close();
  const path = join(dir, '.lora.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE files(id TEXT, source TEXT, personal TEXT, available INTEGER);
    CREATE TABLE legacy_names(id TEXT, name TEXT);
    INSERT INTO legacy_names VALUES ('one','alias.safetensors')`);
  for (const id of ['one', 'two']) {
    const source = { path: id + '.safetensors', title: id, revision: 'a'.repeat(40), sha256: id.repeat(20),
      compatible: true, triggers: ['sun'], gallery: [{ type: 'video', url: 'https://image.civitai.com/a.mp4', seed: 123 }] };
    db.prepare('INSERT INTO files VALUES (?,?,?,1)').run(id, JSON.stringify(source),
      JSON.stringify({ example: 'sunset', description: 'warm', favorite: true }));
  }
  db.close();
  const before = readFileSync(path);
  const config = settingsStore(dir).read().localH3;
  const store = labStore(dir);
  const sync = () => syncCatalog(dir, dir, config, ['alias.safetensors']);
  assert.deepEqual(sync(), { count: 2, installed: 1, legacy: 2 });
  assert.equal(store.assets.get('photo').fileName, 'photo.jpg');
  const row = store.loras.get('kept');
  assert.equal(row.notes, 'keep');
  assert.equal(row.displayName, 'custom');
  assert.equal(row.triggerWords, 'sun');
  assert.equal(row.examples?.[0].seed, 123);
  assert.equal(row.recommendedParams?.samplePrompt, 'sunset');
  assert.equal(row.installStatus, 'installed');
  assert.equal(store.loras.list().find(item => item.legacyId === 'two')?.installStatus, 'not_installed');
  store.upsert({ usageGuide: 'local edit' }, row.id);
  sync();
  assert.equal(store.loras.get(row.id).usageGuide, 'local edit');
  const send: typeof fetch = async url => String(url).endsWith('/api/ref2va')
    ? Response.json({ origin: config.comfyUrl }) : Response.json(['alias.safetensors']);
  for (const triggerWords of ['moon', '']) {
    const api = v2Routes(dir, send);
    const saved = await api.request('/loras/kept', { method: 'PUT', body: JSON.stringify({ triggerWords }) });
    assert.equal(saved.status, 200);
    assert.equal((await api.request('/loras/sync', { method: 'POST' })).status, 200);
    assert.equal(labStore(dir).loras.get('kept').triggerWords, triggerWords);
  }
  assert.deepEqual(before, readFileSync(path));
});

test('settings and SSH changes preserve the catalog root and synchronize the volume binding', async t => {
  const dir = fixture(t);
  const path = join(dir, 'lora-runpod.json');
  writeFileSync(path, JSON.stringify({ projectsRoot: dir, extra: 42 }));
  const api = v2Routes(dir);
  const put = async (localH3: object) => {
    const response = await api.request('/settings', { method: 'PUT', body: JSON.stringify({ localH3 }) });
    assert.equal(response.status, 200);
    return (await response.json()).localH3;
  };
  assert.equal((await put({ comfyUrl: 'https://newpod-8188.proxy.runpod.net', networkVolumeId: 'vol' })).podId, 'newpod');
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { projectsRoot: dir, extra: 42, pod: 'newpod', volume: 'vol' });
  assert.equal((await put({ podId: 'next' })).comfyUrl, 'https://next-8188.proxy.runpod.net');
  const ssh = installRoutes(dir, dir, fetch, undefined, async () => {});
  const target = { podId: 'sshpod', networkVolumeId: 'q3gzmbb472', sshUser: 'fixture', sshKeyPath: join(dir, 'mock'),
    sshPort: 22, remoteLorasDir: '/workspace/ComfyUI/models/loras', sshHost: 'ssh.runpod.io' };
  assert.equal((await ssh.request('/h3/ssh', { method: 'PUT', body: JSON.stringify(target) })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { projectsRoot: dir, extra: 42, pod: 'sshpod', volume: 'q3gzmbb472' });
});

test('SSH settings and retry transfer expose bytes until ComfyUI registration succeeds', async t => {
  const dir = fixture(t);
  const settings = settingsStore(dir);
  const { podId, networkVolumeId, comfyUrl } = settings.read().localH3;
  const target = { podId, networkVolumeId, sshUser: 'fixture', sshKeyPath: join(dir, 'mock'), sshPort: 22,
    remoteLorasDir: '/workspace/ComfyUI/models/loras', sshHost: 'ssh.runpod.io' };
  const item = labStore(dir).upsert({ fileName: 'one.safetensors', downloadUrl: 'https://huggingface.co/one', fileSizeBytes: 200 });
  const gate = Promise.withResolvers<void>();
  let attempts = 0;
  const api = installRoutes(dir, dir, async url => Response.json(String(url).endsWith('/models/loras')
    ? [item.fileName] : { origin: comfyUrl }), undefined, async (_, file, report) => {
    if (!file) return;
    if (!attempts++) throw new Error('fixture');
    report?.(100);
    await gate.promise;
  });
  const request = async (path: string, method = 'GET') => (await api.request(path, {
    method, body: method === 'GET' ? undefined : JSON.stringify(target),
  })).json();
  assert.equal((await request('/h3/ssh/check', 'POST')).checked, true);
  await request('/h3/ssh', 'PUT');
  assert.equal(settings.read().localH3.sshUser, 'fixture');
  const path = '/loras/' + item.id + '/install';
  await request(path, 'POST');
  assert.equal((await request(path + '-status')).status, 'failed');
  const partial = await request(path, 'POST');
  assert.equal(partial.percent, 50);
  assert.equal(partial.bytesDownloaded, 100);
  assert.equal((await request('/loras'))[0].installStatus, 'downloading');
  assert.deepEqual(await request(path + '-status'), partial);
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await request(path + '-status')).status, 'installed');
  assert.equal((await request('/loras'))[0].installStatus, 'installed');
});

test('queue estimates yield to exact steps and expansion reports only the active gateway request', async t => {
  const dir = fixture(t);
  const run = { h3JobId: 'job' } as LoraRun;
  const send = async () => Response.json({ queue_pending: [[0, 'other'], [1, 'job']] });
  await rendering(run, {}, 'https://example.org', send);
  assert.equal(run.queuePosition, 2);
  assert.equal(run.estimated, true);
  await rendering(run, { currentStep: 3, totalSteps: 12 }, 'https://example.org', send);
  assert.equal(run.progressPercent, 25);
  assert.equal(run.estimated, false);
  const gate = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const api = v2Routes(dir, async () => {
    started.resolve();
    return gate.promise;
  });
  settingsStore(dir).update({ openrouter: { apiKey: 'fixture-key' } });
  const form = new FormData();
  form.set('file', new File(['mock'], 'test.png'));
  form.set('slotRole', 'male');
  const asset = await (await api.request('/assets', { method: 'POST', body: form })).json();
  const item = labStore(dir).upsert({ fileName: 'test' });
  const status = async () => (await (await api.request('/lora-test/expand/test')).json()).requesting;
  assert.equal(await status(), false);
  const result = api.request('/lora-test/expand', { method: 'POST', headers: { 'X-Expansion-Id': 'test' },
    body: JSON.stringify({ loraId: item.id, assetIds: [asset.id], userDraft: 'sunset' }) });
  await started.promise;
  assert.equal(await status(), true);
  gate.resolve(Response.json({ choices: [{ message: { content: 'sunset' } }] }));
  await result;
  assert.equal(await status(), false);
});

test('Civitai imports preserve prompts and generated guides have an audit trace', async t => {
  const dir = fixture(t);
  settingsStore(dir).update({ openrouter: { apiKey: 'fixture-key' } });
  const api = v2Routes(dir, async url => {
    if (String(url) === 'https://civitai.com/api/v1/models/42') return Response.json({
      name: 'Fixture', modelVersions: [{ id: 9, modelId: 42, trainedWords: ['warm'],
        files: [{ name: 'demo.safetensors', downloadUrl: 'https://civitai.com/api/download/models/9' }],
        images: [{ type: 'image', url: 'https://image.civitai.com/test.jpg', meta: { prompt: 'sunset', steps: 12 } }],
      }],
    });
    return Response.json({ choices: [{ message: { content: 'fixture guide' } }] });
  });
  const item = await (await api.request('/loras/import', {
    method: 'POST', body: JSON.stringify({ url: 'https://civitai.com/models/42' }),
  })).json();
  assert.equal(item.triggerWords, 'warm');
  assert.equal(item.examples[0].prompt, 'sunset');
  assert.equal(item.civitaiVersionId, '9');
  const result = await (await api.request('/loras/' + item.id + '/generate-profile', { method: 'POST' })).json();
  assert.equal(result.item.usageGuide, 'fixture guide');
  const log = await (await api.request('/llm-logs/' + result.traceId)).json();
  assert.equal(log.entryPoint, 'lora.generate-profile');
  assert.equal(log.promptSlotId, 'v2.lora.profile');
});
