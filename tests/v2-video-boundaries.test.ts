import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { callOpenTvMcpTool, createDefaultMcpDeps } from '../server/mcp/tools.ts';
import { chargeFixture } from './helpers/agent-charge.ts';

const cloud = { providerId: 'openrouter', model: 'bytedance/seedance-2.0' };
const id = 'vid-shot-1';
function local(data: typeof cloud, suffix = 'ref2va') {
  assert.equal(data.providerId, 'local-minimax-h3');
  assert.equal(data.model, 'local/minimax-h3-' + suffix);
}

test('legacy H3 reads, approvals and revision-checked writes share routing', async t => {
  const { studio, project, canvas, state, url, currentSession, pending, approve } = await chargeFixture(t, true);
  const deps = createDefaultMcpDeps({ projectsRoot: studio.store.projectsRoot, configPath: studio.providers.configPath });
  const target = { projectId: project.id, canvasId: canvas.id };
  const call = async (name: string, args = {}) => {
    const result = await callOpenTvMcpTool('opentv_' + name, { ...target, ...args }, deps);
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent as { canvas: { nodes: { data: typeof cloud }[] }; node: { data: typeof cloud } };
  };
  const path = join(project.rootDir, project.canvases[0].file);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  saved.nodes[0].id = id;
  Object.assign(saved.nodes[0].data, cloud, { mode: 'reference-to-video' });
  const original = JSON.stringify(saved);
  writeFileSync(path, original);
  const endpoint = url + '/api/projects/' + project.id + '/canvases/' + canvas.id;
  const loaded = (await (await fetch(endpoint)).json()).canvas;
  local(loaded.nodes[0].data);
  local((await call('get_canvas')).canvas.nodes[0].data);
  local((await call('get_node', { nodeId: id })).node.data);
  const snapshot = await studio.agentRuntime.executeNativeTool((await currentSession())!, 'get_project_snapshot', {}) as typeof loaded;
  local(snapshot.canvas.nodes[0].data);
  assert.equal(readFileSync(path, 'utf8'), original);

  for (const toolName of ['opentv_run_node', 'opentv_run_workflow']) {
    state.scriptedToolCall = body => (body.messages as { role: string }[]).at(-1)?.role === 'tool'
      ? { kind: 'text', text: 'done' }
      : { kind: 'tool', toolName, args: toolName.endsWith('node') ? { nodeId: id, overrides: cloud } : { nodeIds: [id] } };
    const turn = studio.agentRuntime.sendMessage(project.id, (await currentSession())!.id,
      { content: 'Please confirm before running', mode: 'auto', selectedNodeIds: [id] });
    const card = await pending(turn);
    await approve(card.id, 'deny');
    await turn;
    assert.equal(card.charge?.localOnly, true);
    assert.match(card.charge.settings ?? card.detail!, /local-minimax-h3.*local\/minimax-h3-ref2va/);
    assert.doesNotMatch(JSON.stringify(card), /seedance|openrouter/i);
  }
  assert.equal(state.videoSubmissions.length, 0);
  saved.nodes.push({ ...saved.nodes[0], type: 'image', id: 'source', data: { label: 'Frame' } });
  saved.edges = [{ id: 'first', source: 'source', target: id, targetHandle: 'first_frame' }];
  writeFileSync(path, JSON.stringify(saved));
  local((await call('get_node', { nodeId: id })).node.data, 'fl2va');
  saved.edges.push({ ...saved.edges[0], id: 'multi', targetHandle: 'ref_image' });
  writeFileSync(path, JSON.stringify(saved));
  local((await call('get_node', { nodeId: id })).node.data);
  saved.nodes.pop();
  writeFileSync(path, original);
  const put = await fetch(endpoint, { method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nodes: saved.nodes, expectedRevision: loaded.revision }) });
  assert.equal(put.status, 200, await put.text());
  const disk = () => JSON.parse(readFileSync(path, 'utf8')).nodes;
  local(disk()[0].data);
  await call('add_node', { ...cloud, id: 'added', type: 'video', mode: 'image-to-video' });
  local(disk()[1].data, 'fl2va');
  await call('update_node', { ...cloud, nodeId: 'added', mode: 'text-to-video' });
  local(disk()[1].data);
  await call('batch_build_workflow', { nodes: [{ ...cloud, id: 'batch', type: 'video', label: 'Clip', mode: 'image-to-video' }] });
  local(disk()[2].data, 'fl2va');
});

test('an H3 session grant remembers only the local tool', async t => {
  const { studio, currentSession, run, approve, pending } = await chargeFixture(t, true);
  const render = t.mock.method(studio.providers.h3Video!, 'run', async () => {
    throw new Error('Offline H3 fixture');
  });
  const first = run();
  await approve((await pending(first)).id, 'session');
  await first;
  const grants = (await currentSession())?.approvalGrants;
  assert.equal(grants?.scope, undefined);
  assert.deepEqual(grants?.tools, ['opentv_run_node']);
  await run();
  assert.equal(render.mock.callCount(), 2);
});
