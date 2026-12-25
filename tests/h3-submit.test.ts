import { getEnvironmentData } from 'node:worker_threads';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';

test('FL2VA submits the selected ComfyUI graph with exact uploaded frame names', async t => {
  const home = await mkdtemp(join(tmpdir(), 'h3-submit-'));
  const fixture = manageOpenDesignFixture(t, home);
  const template = getEnvironmentData('test-h3-template') ??
    JSON.stringify({ 130: { class_type: 'MiniMaxH3ImageToVideo', inputs: { length: 144 } } });
  if (typeof template !== 'string') throw Error('Expected a workflow path');
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TMP: home, TEMP: home, OPENTV_HOME: home,
    OPENTV_TELEMETRY: '0', OPENTV_PROJECTS_DIR: home, OPENTV_LOCAL_H3_WORKFLOW: template });
  const server = await createServer({ projectsDir: home, configPath: join(home, 'config.json'), enableWatcher: false,
    templatesPath: join(home, 'templates.json'), writeRuntimeState: false });
  fixture.trackStudio(server);
  const providerId = 'local-minimax-h3';
  await server.providers.upsertProvider({ id: 'opendesign-account', enabled: false });
  await server.providers.upsertProvider({ id: providerId, kind: 'local-video', name: 'mock', enabled: true,
    baseUrl: 'https://comfy.example.test', notes: 'engine=comfyui;ref2va=companion' });
  await server.providers.updateUserSettings({ preferRunPodH3: true });
  const calls: string[] = [];
  const graphs: Record<string, { class_type: string; inputs: Record<string, [string, number]> }>[] = [];
  let uploads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    if (String(url).endsWith('/upload/image')) return Response.json({ subfolder: 'in', name: ++uploads + '.png' });
    if (String(url).endsWith('/prompt')) graphs.push(JSON.parse(String(init?.body)).prompt);
    return Response.json({ error: 'stop at mock submission' }, { status: 400 });
  });
  for (const [i, mode] of ['text-to-video', 'image-to-video', 'first-last-frame'].entries()) {
    uploads = 0;
    await assert.rejects(server.providers.generateVideo({ providerId, model: 'local/minimax-h3-fl2va', mode,
      prompt: 'test', duration: 6, image: i ? VALID_PNG_BUFFER : undefined, lastImage: i === 2 ? VALID_PNG_BUFFER : undefined }));
    assert.equal(graphs.length, i + 1);
    const graph = graphs[i];
    const node = graph[130];
    assert.equal(node.class_type, 'MiniMaxH3ImageToVideo');
    assert.equal(node.inputs.length, 144);
    assert.equal(uploads, i);
    for (const [index, slot] of ['first_frame', 'last_frame'].entries()) {
      if (index >= i) assert.equal(node.inputs[slot], undefined);
      else assert.deepEqual(graph[node.inputs[slot][0]], { class_type: 'LoadImage', inputs: { image: 'in/' + (index + 1) + '.png' } });
    }
  }
  assert.equal(calls.length, 6);
  assert.ok(calls.every(url => url.startsWith('https://comfy.example.test/')));
  const seeds: number[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/ref2va')) return Response.json({ origin: 'https://comfy.example.test' });
    const form = init?.body as FormData;
    seeds.push(JSON.parse(String(form.get('settings'))).seed);
    return Response.json({ error: 'mock rejection' }, { status: 400 });
  });
  for (const [idempotencyKey, seed] of [['first'], ['first'], ['next'], ['zero', 0], ['manual', 123]] as const) {
    await assert.rejects(server.providers.generateVideo({ providerId, model: 'local/minimax-h3-ref2va', mode: 'reference-to-video',
      prompt: 'test', duration: 6, referenceImages: [VALID_PNG_BUFFER], idempotencyKey, extraParams: { seed } }));
  }
  assert.ok(Number.isSafeInteger(seeds[0]));
  assert.equal(seeds[0], seeds[1]);
  assert.notEqual(seeds[0], seeds[2]);
  assert.deepEqual(seeds.slice(3), [0, 123]);
});
