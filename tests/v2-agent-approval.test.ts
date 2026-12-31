import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCharge } from '../server/agents/charge.ts';
import { chargeFixture } from './helpers/agent-charge.ts';

test('disconnect grants survive reload and only allow-all also covers deletion and billing', async t => {
  const { studio, project, canvas, state, run, pending, approve, currentSession } = await chargeFixture(t);
  const { store, agentRuntime } = studio;
  await store.addNode(project.id, canvas.id, { id: 'source', type: 'text', data: { label: 'Input' } });
  const connect = () => store.connectNodes(project.id, canvas.id, { source: 'source', target: 'clip' });
  await connect();
  const paid = state.scriptedToolCall;
  let remove = false;
  state.scriptedToolCall = body => (body.messages as { role: string }[]).at(-1)?.role === 'tool'
    ? { kind: 'text', text: 'done' }
    : remove ? { kind: 'tool', toolName: 'opentv_delete_node', args: { nodeId: 'source' } }
      : { kind: 'tool', toolName: 'opentv_disconnect_nodes', args: { source: 'source', target: 'clip' } };
  const first = run();
  await approve((await pending(first)).id, 'session');
  await first;
  await connect();
  await run();
  assert.equal((await store.getCanvas(project.id, canvas.id)).edges.length, 0);
  remove = true;
  const deletion = run();
  const card = await pending(deletion);
  assert.equal(card.target, 'opentv_delete_node');
  await agentRuntime.approveAction(project.id, (await currentSession())!.id, card.id, 'approve', true);
  await deletion;
  assert.equal((await currentSession())?.approvalGrants?.scope, 'all');
  state.scriptedToolCall = paid;
  await run();
  assert.equal(state.videoSubmissions.length, 1);
});

test('paid approval survives disk reload across tools and stops at a new session', async t => {
  const { state, run, approve, pending, newSession, currentSession } = await chargeFixture(t);
  const first = run();
  await approve((await pending(first)).id, 'approve');
  await first;
  assert.equal((await currentSession())?.approvalGrants?.scope, 'paid');
  state.scriptedToolCall = body => (body.messages as { role: string }[]).at(-1)?.role === 'tool'
    ? { kind: 'text', text: 'done' }
    : { kind: 'tool', toolName: 'opentv_run_workflow', args: { nodeIds: ['clip'] } };
  await run();
  assert.equal(state.videoSubmissions.length, 2);
  await newSession();
  const next = run();
  await approve((await pending(next)).id, 'deny');
  await next;
  assert.equal(state.videoSubmissions.length, 2);
});

for (const permissionMode of ['auto', 'on-request'] as const) {
  test('v2 Agent gates only external media in ' + permissionMode, { timeout: 20000 }, async t => {
    const { studio, project, canvas, state, currentSession, pending, approve } = await chargeFixture(t, true);
    const session = (await currentSession())!;
    const cloud = 'google/gemini-2.5-flash-image';
    const text = 'google/gemini-3.5-flash';
    for (const id of ['a', 'b', 'cloud']) {
      await studio.store.addNode(project.id, canvas.id, { id, type: 'image', data: {
        prompt: 'Tree', ...(id === 'cloud' && { providerId: 'openrouter', model: cloud }),
      } });
    }
    for (const type of ['script', 'director', 'text'] as const) {
      await studio.store.addNode(project.id, canvas.id, { id: type, type,
        data: { prompt: 'Tree', providerId: 'openrouter', model: text } });
    }
    const resolve = studio.providers.resolveModel.bind(studio.providers);
    t.mock.method(studio.providers, 'resolveModel', async (...args: Parameters<typeof resolve>) =>
      args[0] === text ? { provider: { id: 'openrouter' }, model: { id: text, modality: 'text' } } : resolve(...args));
    const offline = async () => { throw new Error('Offline executor'); };
    const single = t.mock.method(studio.executor, 'runNode', offline);
    const batch = t.mock.method(studio.executor, 'runWorkflow', offline);
    const run = (...ids: string[]) => {
      const toolName = ids.length === 1 ? 'opentv_run_node' : 'opentv_run_workflow';
      const args = ids.length === 1 ? { nodeId: ids[0] } : { nodeIds: ids };
      state.scriptedToolCall = body => (body.messages as { role: string }[]).at(-1)?.role === 'tool'
        ? { kind: 'text', text: 'done' } : { kind: 'tool', toolName, args };
      return studio.agentRuntime.sendMessage(project.id, session.id,
        { content: 'Run the selected nodes', mode: 'auto', permissionMode, selectedNodeIds: ids });
    };
    await run('a');
    assert.equal(single.mock.callCount(), 1);
    await run('a', 'b', 'clip');
    await run('a', 'clip', 'script', 'director', 'text');
    assert.equal(batch.mock.callCount(), 2);
    const mixed = run('a', 'b', 'cloud');
    const card = await pending(mixed);
    assert.ok(card.charge?.settings?.includes(cloud));
    assert.equal(card.charge?.localOnly, false);
    await approve(card.id, 'deny');
    await mixed;
    assert.equal(batch.mock.callCount(), 2);
    const paid = run('cloud');
    const image = await pending(paid);
    assert.ok(image.detail?.includes(cloud));
    await approve(image.id, 'session');
    await paid;
    await run('cloud');
    assert.equal(single.mock.callCount(), 3);
    assert.equal((await currentSession())?.approvalGrants?.scope, 'paid');
  });
}

test('v2 entity extraction and unbound director use the resolved default text provider', async t => {
  const { studio, project, canvas } = await chargeFixture(t, true);
  const { providers, store } = studio;
  const text = 'openai/gpt-4o';
  const account = await providers.getAccountStatus();
  const { canvas: current } = await store.addNode(project.id, canvas.id, { id: 'story', type: 'director', data: { prompt: 'Tree' } });
  const settings = await providers.getUserSettings();
  t.mock.method(providers, 'getUserSettings', async () => ({ ...settings, defaultModels: { text } }));
  const resolver = t.mock.method(providers, 'resolveModel', async () => ({
    provider: { id: 'openrouter' }, model: { id: text, modality: 'text' },
  }));
  for (const tool of ['opentv_extract_entities', 'opentv_run_node']) {
    const snapshot = await resolveCharge(providers, account, current, tool, { nodeId: 'story' }, {});
    assert.equal(snapshot.exempt, true);
    assert.equal(snapshot.nodes[0].provider, 'openrouter');
    assert.equal(snapshot.scope, null);
  }
  assert.deepEqual(resolver.mock.calls.map(call => call.arguments[0]), [text, text]);
});
