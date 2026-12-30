import assert from 'node:assert/strict';
import test from 'node:test';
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
