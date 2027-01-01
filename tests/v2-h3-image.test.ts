import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { callOpenTvMcpTool, createDefaultMcpDeps } from '../server/mcp/tools.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { prepareLocalH3ImagePrompt } from '../server/v2/image-provider.ts';
import { renderingNow, persist, runtime } from '../server/v2/runpod-activity.ts';
import { chargeDetail, chargeSnapshot } from '../server/agents/charge.ts';
import { h3ImageId, h3ImageSize, h3ImageBinding } from '../shared/v2/h3-image.ts';
import { chargeFixture } from './helpers/agent-charge.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('short prompts get neutral local detail, while long prompts retain their original text', () => {
  const prepare = prepareLocalH3ImagePrompt;
  assert.match(prepare('雪地上的红苹果'), /视觉作品：雪地上的红苹果。主体/);
  assert.match(prepare('A red apple on snow.'), /visual depiction showing A red apple on snow\. The main/);
  assert.match(prepare('换成蓝色', 1), /<Picture 1> 换成蓝色/);
  assert.match(prepare('图1 与 @image2、Image 3、@Image4', 4), /<Picture 1> 与 <Picture 2>、<Picture 3>、<Picture 4>/);
  assert.match(prepare('Add a hat to <Picture 2>', 2), /<Picture 1> Add a hat to <Picture 2>/);
  for (const text of ['白雪覆盖着森林'.repeat(12), 'A clear description of the entire scene. '.repeat(9)]) {
    assert.equal(prepare(text), text);
    assert.equal(prepare('<Picture 1> ' + text, 1), '<Picture 1> ' + text);
  }
});

test('H3 Image dimensions preserve the 4 MP floor and align to 32 pixels', () => {
  for (const [aspect, width, height] of [
    ['1:1', 2048, 2048], ['16:9', 2688, 1504], ['9:16', 1504, 2688], ['4:3', 2304, 1728],
    ['3:4', 1728, 2304], ['3:2', 2464, 1632], ['2:3', 1632, 2464], ['21:9', 3072, 1312],
  ] as const) {
    for (const tier of ['', '1K', '2K']) assert.deepEqual(h3ImageSize(aspect, tier), { width, height });
    for (const tier of ['4K', '8K']) {
      const result = h3ImageSize(aspect, tier);
      assert.equal(Math.max(result.width, result.height), 4096);
      assert.equal(result.width % 32 + result.height % 32, 0);
    }
  }
});

test('normal director auto-wires local H3 keyframes', async t => {
  const { studio, project, canvas } = await chargeFixture(t, true);
  t.mock.method(studio.providers, 'generateText', async (input: { beforeDispatch?: () => Promise<void> }) => {
    await input.beforeDispatch?.();
    return { content: JSON.stringify({ shots: [{ title: 'River', visualPrompt: 'A blue river', durationSec: 5 }] }),
      modelId: 'mock', providerId: 'mock', estimatedCostUsd: 0 };
  });
  const { node } = await studio.store.addNode(project.id, canvas.id, { type: 'director', data: { prompt: 'River' } });
  const result = await studio.executor.runNode(project.id, canvas.id, node.id);
  const frame = result.canvas.nodes.find(n => n.type === 'image');
  assert.equal(frame?.data.model, h3ImageId);
  assert.equal(frame?.data.providerId, h3ImageBinding.providerId);
});

test('native Agent and MCP create H3 images and run without confirmation', async t => {
  const { studio, project, canvas, state, currentSession } = await chargeFixture(t, true);
  const session = (await currentSession())!;
  await studio.agentRuntime.executeNativeTool(session, 'create_canvas_node', { type: 'image', prompt: 'Tree' });
  const deps = createDefaultMcpDeps({ projectsRoot: studio.store.projectsRoot, configPath: studio.providers.configPath });
  const result = await callOpenTvMcpTool('opentv_add_node', {
    projectId: project.id, canvasId: canvas.id, type: 'image', prompt: 'River',
  }, deps);
  assert.ok(!result.isError, JSON.stringify(result.content));
  const images = (await studio.store.getCanvas(project.id, canvas.id)).nodes.filter(n => n.type === 'image');
  assert.equal(images.length, 2);
  for (const { data } of images) assert.deepEqual({ providerId: data.providerId, model: data.model }, h3ImageBinding);
  const nodeId = images[0].id;
  state.scriptedToolCall = body => (body.messages as { role: string }[]).at(-1)?.role === 'tool'
    ? { kind: 'text', text: 'done' } : { kind: 'tool', toolName: 'opentv_run_node', args: { nodeId } };
  const job = t.mock.method(studio.executor, 'runNode', async () => { throw new Error('Offline'); });
  await studio.agentRuntime.sendMessage(project.id, session.id,
    { content: 'Please confirm before running', mode: 'auto', selectedNodeIds: [nodeId] });
  assert.equal(job.mock.callCount(), 1);
  assert.equal((await currentSession())?.approvalGrants?.scope, undefined);
});

test('v2 defaults to H3 Image for canvas, Agent and MCP, retains an explicit OpenRouter binding', async t => {
  const home = mkdtempSync(join(tmpdir(), 'h3-image-'));
  const dir = join(home, 'v2');
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: dir, OPENTV_TELEMETRY: '0' });
  const settings = settingsStore(dir);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const forms: FormData[] = [];
  const cloud = 'google/gemini-2.5-flash-image';
  let offline = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(String(url));
    if (path.hostname === 'openrouter.ai' && path.pathname.endsWith('/models')) {
      return Response.json({ data: [{ id: cloud, modality: 'image' }] });
    }
    assert.equal(path.origin, settings.read().localH3.bridgeUrl);
    assert.ok(renderingNow(dir));
    if (offline) throw new TypeError('Offline');
    if (path.pathname === '/api/image') return Response.json({ origin: settings.read().localH3.comfyUrl,
      capabilities: { image: true, edit: true }, model: 'mock', vae: 'mock' });
    if (path.pathname.endsWith('/result.png')) return new Response(png);
    assert.match(path.pathname, /^\/api\/image\/canvas-/);
    if (init?.body instanceof FormData) forms.push(init.body);
    return Response.json({ id: path.pathname.split('/').at(-1), prompt_id: 'mock', url: path.pathname + '/result.png' },
      { status: init?.body && forms.length === 1 ? 202 : 200 });
  });
  const studio = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(studio);
  const { store, providers } = studio;
  const deps = createDefaultMcpDeps({ projectsRoot: store.projectsRoot, configPath: providers.configPath });
  await providers.upsertProvider({ id: 'openrouter', enabled: true, apiKey: 'mock' });
  const models = await providers.listModels({ modality: 'image' });
  assert.equal(models[0].id, h3ImageId);
  assert.ok(models.some(m => m.providerId === 'openrouter' && m.id === cloud));
  assert.equal((await providers.resolveModel(undefined, 'image')).model.id, h3ImageId);
  assert.equal((await providers.getUserSettings()).defaultModels?.image, h3ImageId);
  assert.deepEqual(await providers.resolveNodeModelBinding({ nodeType: 'image' }), h3ImageBinding);
  assert.equal((await providers.resolveModel(cloud, 'image', 'openrouter')).provider.id, 'openrouter');
  const { project, canvas } = await store.createProject({ name: 'Test', aspectRatio: '9:16' });
  const ids = [project.id, canvas.id] as const;
  persist(dir, { activePodId: 'mock', lastActivityAt: 1 });
  for (const count of [0, 2]) {
    const { node } = await store.addNode(...ids, { type: 'image', data: {
      prompt: count ? '@Image1 @image2 Image 1' : 'Tree', mode: count ? 'image-to-image' : 'text-to-image' } });
    for (let n = 0; n < count; n++) {
      const asset = await store.saveAssetBuffer(project.id, { filename: 'image.png', kind: 'image', buffer: png });
      const source = await store.addNode(...ids, { type: 'image', data: { inputAssets: [asset] } });
      await store.connectNodes(...ids, { source: source.node.id, target: node.id, targetHandle: 'ref_image' });
    }
    const args = { projectId: project.id, canvasId: canvas.id, nodeId: node.id };
    const snapshot = chargeSnapshot(await providers.getAccountStatus(), await store.getCanvas(...ids), 'opentv_run_node', args, {}, true);
    assert.ok(snapshot.localOnly);
    assert.match(chargeDetail(snapshot, models).description, /local-minimax-h3.*\$0/);
    const run = await callOpenTvMcpTool('opentv_run_node', args, deps);
    assert.ok(!run.isError, JSON.stringify(run.content));
    const data = (await store.getCanvas(...ids)).nodes.find(n => n.id === node.id)!.data;
    assert.equal(data.status, 'completed', JSON.stringify(run.content));
    assert.equal(data.model, h3ImageId);
    assert.equal(data.providerId, h3ImageBinding.providerId);
    assert.equal(data.lastCostUsd, 0);
    const form = forms.at(-1)!;
    assert.match(String(form.get('prompt')), count ? /<Picture 1> <Picture 2> <Picture 1>/ : /showing Tree\./);
    const refs = JSON.parse(String(form.get('references_json'))).references;
    assert.equal(refs.length, count);
    for (const ref of refs) assert.deepEqual(Buffer.from(await (form.get(ref.file) as Blob).arrayBuffer()), png);
    assert.ok(!renderingNow(dir));
    assert.ok(runtime(dir).lastActivityAt! > 1);
  }
  offline = true;
  await assert.rejects(providers.generateImage({ prompt: 'Tree' }), /RUNPOD_OFFLINE.*一键开机 RunPod.*8199.*OpenRouter/);
  assert.ok(!renderingNow(dir));
});
