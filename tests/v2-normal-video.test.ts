import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { callOpenTvMcpTool, createDefaultMcpDeps } from '../server/mcp/tools.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('v2 video catalog and Agent execution use only H3, including legacy cloud nodes', async t => {
  const home = mkdtempSync(join(tmpdir(), 'normal-h3-'));
  const dir = join(home, 'v2');
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: dir, OPENTV_TELEMETRY: '0' });
  const settings = settingsStore(dir);
  const forms: FormData[] = [];
  const video = Buffer.from('0000ftypISOM0000');
  const routes: string[] = [];
  const request = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(String(url));
    if (path.hostname === 'openrouter.ai' && path.pathname.endsWith('/models')) {
      return Response.json({ data: [{ id: 'google/gemini-2.5-flash-image', modality: 'image' },
        { id: 'openai/gpt-4o', modality: 'text' }, { id: 'bytedance/seedance-2.0', modality: 'video' }] });
    }
    routes.push(path.origin);
    if (path.pathname === '/api/ref2va') return Response.json({ origin: settings.read().localH3.comfyUrl,
      capabilities: { ref2va: true, fl2va: true } });
    if (path.pathname.endsWith('/result.mp4')) return new Response(video);
    if (init?.body instanceof FormData) forms.push(init.body);
    return Response.json({ id: path.pathname.split('/').at(-1), prompt_id: 'mock', url: path.pathname + '/result.mp4' },
      { status: init?.body && forms.length === 1 ? 202 : 200 });
  });
  const studio = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(studio);
  const { store, providers } = studio;
  const deps = createDefaultMcpDeps({ projectsRoot: store.projectsRoot, configPath: providers.configPath });
  await providers.upsertProvider({ id: 'openrouter', enabled: true, apiKey: 'mock' });
  const { url } = await studio.listen(0, '127.0.0.1');
  const api = (path: string) => request(url + '/api/' + path, { headers: { range: 'bytes=0-7' } });
  const model = 'local/minimax-h3-';
  for (const result of [await (await api('models?modality=video')).json(),
    (await callOpenTvMcpTool('opentv_list_models', { modality: 'video' }, deps)).structuredContent]) {
    assert.ok(result?.models, JSON.stringify(result));
    assert.deepEqual(result.models.map((m: { id: string }) => m.id).sort(), [model + 'fl2va', model + 'ref2va']);
    assert.ok(result.models.every((m: { available: boolean }) => m.available));
  }
  const all = await providers.listModels();
  assert.ok(all.some(m => m.providerId === 'openrouter' && m.modality === 'image'));
  assert.ok(all.some(m => m.providerId === 'openrouter' && m.modality === 'text'));
  assert.equal(all.filter(m => m.modality === 'video').length, 2);
  assert.equal((await providers.getUserSettings()).defaultModels?.video, model + 'ref2va');
  const batch = await store.createProject({ name: 'Legacy' });
  const built = await callOpenTvMcpTool('opentv_batch_build_workflow', {
    projectId: batch.project.id, canvasId: batch.canvas.id,
    nodes: [{ id: 'old', type: 'video', label: 'Clip', mode: 'image-to-video', prompt: 'Walk',
      providerId: 'openrouter', model: 'bytedance/seedance-2.0' }],
  }, deps);
  assert.ok(!built.isError, JSON.stringify(built.content));
  const bound = (await store.getCanvas(batch.project.id, batch.canvas.id)).nodes[0].data;
  assert.equal(bound.providerId, 'local-minimax-h3');
  assert.equal(bound.model, model + 'fl2va');
  const { project, canvas } = await store.createProject({ name: 'Test', aspectRatio: '9:16' });
  routes.length = 0;
  const ids = [project.id, canvas.id] as const;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  for (const [i, mode] of ['fl2va','ref2va','ref2va'].entries()) {
    const { node } = await store.addNode(...ids, { type: 'video', data: { prompt: 'Walk', providerId: 'openrouter',
      model: 'bytedance/seedance-2.0', mode: ['image-to-video', 'reference-to-video', 'text-to-video'][i] } });
    const count = [1, 2, 0][i];
    for (let n = 0; n < count; n++) {
      const asset = await store.saveAssetBuffer(project.id, { filename: 'image.png', kind: 'image', buffer: png });
      const source = await store.addNode(...ids, { type: 'image', data: { inputAssets: [asset] } });
      await store.connectNodes(...ids, { source: source.node.id, target: node.id, targetHandle: i ? 'ref_image' : 'first_frame' });
    }
    if (i === 1) settings.update({ localH3: { bridgeUrl: 'http://127.0.0.1:8299', defaults: { qualityPreset: 'standard' } } });
    const run = await callOpenTvMcpTool(i ? 'opentv_run_workflow' : 'opentv_run_node',
      { projectId: project.id, canvasId: canvas.id, ...i ? { nodeIds: [node.id] } : { nodeId: node.id } }, deps);
    assert.ok(!run.isError, JSON.stringify(run.content));
    const data = (await store.getCanvas(...ids)).nodes.find(n => n.id === node.id)!.data;
    assert.equal(data.status, 'completed', JSON.stringify(run.content));
    assert.equal(data.model, model + mode);
    assert.equal(data.providerId, 'local-minimax-h3');
    const path = data.takeHistory![data.activeTakeIndex!].outputAssets![0].relativePath;
    assert.equal(data.outputAssets![0].relativePath, path);
    assert.match(path, /^assets\/videos\//);
    assert.deepEqual(readFileSync(join(project.rootDir, path)), video);
    const stream = await api('projects/' + project.id + '/assets/file?path=' + encodeURIComponent(path));
    assert.equal(stream.status, 206);
    await stream.arrayBuffer();
    assert.equal(forms[i].get('mode'), mode);
    assert.equal(forms[i].get('loras'), '[]');
    assert.equal(JSON.parse(String(forms[i].get('references_json'))).references.length, count);
    const { width, height } = JSON.parse(String(forms[i].get('settings')));
    assert.deepEqual([width, height], i ? [480, 832] : [352, 640]);
    assert.ok(routes.every(r => r === settings.read().localH3.bridgeUrl), JSON.stringify(routes));
    routes.length = 0;
  }
});

test('H3 transport reports an offline GPU for unreachable bridges and upstream gateway failures', async () => {
  const { h3Request } = await import('../server/v2/h3-render.ts');
  for (const status of [0, 502, 503]) {
    const send = async () => {
      if (!status) throw new TypeError('fetch failed');
      return new Response(null, { status });
    };
    await assert.rejects(h3Request(send, 'http://127.0.0.1:1', {}), /RUNPOD_OFFLINE.*一键开机 RunPod.*Start RunPod/);
  }
});
