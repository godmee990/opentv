import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { createOpenTvAgentTools } from '../server/agents/pi-tools.ts';
import { TurnGuard } from '../server/agents/turn-guard.ts';
import { ProviderService } from '../server/providers/store.ts';
import { h3Binding } from '../shared/h3-routing.ts';

const cloud = { model: 'bytedance/seedance-2.0', providerId: 'openrouter' };
test('H3 modes are explicit and incompatible combinations fail closed', () => {
  assert.equal(h3Binding({}).mode, 'text-to-video');
  assert.equal(h3Binding({ hasFirstFrame: true }).mode, 'image-to-video');
  assert.equal(h3Binding({ hasLastFrame: true }).mode, 'first-last-frame');
  assert.equal(h3Binding({ hasVideoInput: true }).mode, 'reference-to-video');
  assert.throws(() => h3Binding({ mode: 'upscale' }));
  assert.throws(() => h3Binding({ hasFirstFrame: true, hasReferenceImages: true }));
});

for (const pi of [false, true]) test((pi ? 'Pi' : 'native') + ' overrides explicit Seedance on build, update and connect', async t => {
  const home = await mkdtemp(join(tmpdir(), 'h3-routing-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TMP: home, TEMP: home, OPENTV_HOME: home, OPENTV_TELEMETRY: '0', OPENTV_PROJECTS_DIR: home });
  const configPath = join(home, 'config.json');
  const server = await createServer({ projectsDir: home, configPath, enableWatcher: false, writeRuntimeState: false,
    templatesPath: join(home, 'templates.json') });
  fixture.trackStudio(server);
  const { store, providers, agentRuntime, executor } = server;
  assert.ok(!(await providers.getUserSettings()).preferRunPodH3);
  await providers.updateUserSettings({ preferRunPodH3: true });
  assert.equal((await new ProviderService(configPath).getUserSettings()).preferRunPodH3, true);
  t.mock.method(providers, 'listModels', async () => []);
  t.mock.method(providers, 'listProviders', async () => []);
  t.mock.method(providers, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
  const { project, canvas } = await store.createProject({ name: 'routing' });
  const projectId = project.id, canvasId = canvas.id;
  const session = await agentRuntime.createSession(projectId, { agentId: 'opentv-native', modelId: 'test', mode: 'auto' });
  const turn = new TurnGuard({ projectId, canvasId, revision: canvas.revision!, mode: 'auto',
    selectedNodeIds: [], initialNodeIds: [], requiredProviderIds: {} }, 'build');
  const tools = createOpenTvAgentTools({ projectStore: store, providers, executor, turn });
  async function call(name: string, args: Record<string, unknown>) {
    if (!pi) return agentRuntime.executeNativeTool(session, name, args, turn);
    const result = await tools.find(item => item.name === 'opentv_' + name)!.execute(args, {
      projectId, canvasId, mode: 'auto', signal: new AbortController().signal, confirm: async () => false,
    });
    assert.ok(!result.isError, JSON.stringify(result));
  }
  await call('batch_build_workflow', { nodes: [{ id: 'still', type: 'image' },
    { id: 'film', type: 'video', ...cloud }, { id: 'next', type: 'video', ...cloud }],
    edges: [{ source: 'still', target: 'film', targetHandle: 'ref_image' }] });
  const read = async (id: string) => (await store.getCanvas(projectId, canvasId)).nodes.find(n => n.id === id)!.data;
  assert.equal((await read('film')).model, 'local/minimax-h3-ref2va');
  assert.equal((await read('next')).mode, 'text-to-video');
  await call('update_node', { nodeId: 'film', ...cloud });
  assert.equal((await read('film')).providerId, 'local-minimax-h3');
  await call('connect_nodes', { source: 'still', target: 'next', targetHandle: 'first_frame' });
  assert.equal((await read('next')).mode, 'image-to-video');
  assert.notEqual((await read('still')).providerId, 'local-minimax-h3');
  await providers.updateUserSettings({ preferRunPodH3: false });
  assert.ok(!(await new ProviderService(configPath).getUserSettings()).preferRunPodH3);
  assert.equal((await read('film')).model, 'local/minimax-h3-ref2va');
});
