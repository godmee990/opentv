import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { probeRef2va } from '../server/providers/local-ref2va.ts';
import { testLocalVideoConnection } from '../server/providers/local-video.ts';
import { createServer } from './fixtures/server.ts';

const engines = ['comfyui', 'freevideo', 'sglang', 'tela'] as const;
const id = 'local-minimax-h3';

test('Test & Connect keeps a working Local H3 provider when a different URL returns an HTML fallback', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'local-connect-'));
  const configPath = join(dir, 'config.json');
  const backend = createHttpServer((req, res) => {
    req.resume();
    if (req.url === '/working/system_stats') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ system: {}, devices: [] }));
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<html><title>private fallback page</title></html>');
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  t.after(() => {
    backend.close();
    backend.closeAllConnections();
  });
  const address = backend.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port;
  const server = await createServer({
    configPath, projectsDir: join(dir, 'projects'), enableWatcher: false, writeRuntimeState: false,
  });
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const connect = (engine: string, baseUrl: string) => server.app.request('/api/local-h3/connect', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ engine, baseUrl, verify: true }),
  });
  assert.equal((await connect('comfyui', url + '/working')).status, 200);
  const before = await readFile(configPath, 'utf8');
  assert.equal((await server.providers.listProviders()).find(p => p.id === id)?.baseUrl, url + '/working');
  for (const engine of engines) {
    const response = await connect(engine, url + '/wrong');
    assert.equal(response.status, 400, engine);
    const message = await response.text();
    assert.match(message, /system_stats|v1\/models/);
    assert.doesNotMatch(message, /private fallback page/);
    assert.equal(await readFile(configPath, 'utf8'), before);
  }
});

test('external H3 reconnect keeps an explicit companion only across compatible ComfyUI endpoints', async t => {
  const root = await mkdtemp(join(tmpdir(), 'h3-reconnect-'));
  const server = await createServer({ configPath: join(root, 'config.json'), projectsDir: root, enableWatcher: false, writeRuntimeState: false });
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const url = 'https://new-8188.proxy.runpod.net';
  const old = 'https://old-8188.proxy.runpod.net';
  const save = (notes: string) => server.providers.upsertProvider({ id, kind: 'local-video', enabled: true, baseUrl: old,
    notes, defaultVideoModel: 'local/minimax-h3-ref2va' });
  const original = fetch;
  t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    if (String(target) === 'http://127.0.0.1:8199/api/ref2va') return Response.json({ origin: url, digestReview: true });
    if (String(target).endsWith('/system_stats')) return Response.json({ system: {}, devices: [] });
    if (String(target).startsWith('https://')) throw Error('Unexpected host');
    return original(target, init);
  });
  const connect = async (baseUrl = url, engine = 'comfyui') => {
    const response = await server.app.request('/api/local-h3/connect', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine, baseUrl, verify: engine === 'comfyui' }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  await save('engine=comfyui;ref2va=companion; custom=yes');
  for (let i = 0; i < 2; i++) {
    const result = await connect();
    assert.equal(result.ref2va, 'ready');
    assert.equal(result.provider.notes, 'engine=comfyui; ref2va=companion; custom=yes');
    assert.equal(result.provider.defaultVideoModel, 'local/minimax-h3-ref2va');
  }
  assert.equal((await connect('https://example.invalid')).ref2va, 'configure');
  await save('engine=comfyui;ref2va=off');
  assert.equal((await connect()).ref2va, 'configure');
  await save('engine=comfyui;ref2va=companion');
  assert.equal((await connect(url, 'freevideo')).provider.notes, 'engine=freevideo');
  assert.equal((await connect()).ref2va, 'configure');
});

test('companion probe checks the fixed local endpoint, origin and LoRA capability', async () => {
  const origin = 'https://demo-8188.proxy.runpod.net';
  const probe = (body: object, status = 200, lora = true) => probeRef2va(origin, lora, async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:8199/api/ref2va');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.body, undefined);
    assert.equal(init?.headers, undefined);
    assert.ok(init?.signal);
    return Response.json(body, { status });
  });
  assert.equal(await probe({ origin, digestReview: true }), 'ready');
  assert.equal(await probe({ origin }, 200, false), 'ready');
  assert.equal(await probe({ origin, digestReview: 'true' }), 'digestReview');
  assert.equal(await probe({ origin: origin + '/', digestReview: true }), 'originMismatch');
  assert.equal(await probe({ origin, digestReview: true }, 502), 'referencePack');
  assert.equal(await probe({ origin, digestReview: true }, 503), 'unreachable');
  assert.equal(await probe({ origin, digestReview: true, extra: 'x'.repeat(5000) }), 'unreachable');
  assert.equal(await probeRef2va(origin, true, async () => { throw Error('offline'); }), 'unreachable');
});

for (const engine of engines) {
  test(engine + ' checks the response shape without requiring optional server metadata', async t => {
    const comfy = engine === 'comfyui' || engine === 'freevideo';
    const valid = comfy ? { devices: [] } : { data: [] };
    let body = '';
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.endsWith('/health')) return new Response(null, { status: 404 });
      return new Response(body);
    });
    const check = () => testLocalVideoConnection({
      id, kind: 'local-video', name: 'Test', enabled: true, baseUrl: 'http://127.0.0.1:8188', notes: 'engine=' + engine,
    });
    for (const invalid of ['{"private":', 'null', '{}', JSON.stringify(comfy ? { data: [] } : { system: {} }),
      JSON.stringify({ ...valid, error: 'private' })]) {
      body = invalid;
      const result = await check();
      assert.equal(result.ok, false);
      assert.doesNotMatch(result.message, /private/);
    }
    body = JSON.stringify(valid);
    assert.equal((await check()).ok, true);
  });
}
