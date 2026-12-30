import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { createTv104Fixture, PLUS_MEDIA_MODELS } from './opendesign-workspace-fixture.ts';

export async function chargeFixture(t: TestContext, v2 = false) {
  const { studio, state, url, workspaces } = await createTv104Fixture(t, { v2 });
  Object.assign(workspaces[1], { planTier: 'plus', workspaceName: 'Team B', balanceUsd: '9' });
  state.freeModels = PLUS_MEDIA_MODELS;
  const { project, canvas } = await studio.store.createProject({ name: 'Charge confirmation' });
  const openSession = () => studio.agentRuntime.createSession(project.id, {
    canvasId: canvas.id, permissionMode: 'auto', modelId: 'opendesign:deepseek-v4.1-flash',
  });
  let session = await openSession();
  const newSession = async () => { session = await openSession(); };
  await studio.store.addNode(project.id, canvas.id, {
    id: 'clip', type: 'video', data: {
      label: 'Clip', model: 'opendesign:happywan', providerId: 'opendesign-account',
      prompt: 'red ball', mode: 'text-to-video', durationSec: 4, resolution: '480p',
    },
  });
  state.scriptedToolCall = body => (body.messages as { role: string }[]).at(-1)?.role === 'tool'
    ? { kind: 'text', text: 'done' }
    : { kind: 'tool', toolName: 'opentv_run_node', args: { nodeId: 'clip' } };
  const run = (content = 'Please confirm before running the selected video node') =>
    studio.agentRuntime.sendMessage(project.id, session.id, { content, mode: 'auto', selectedNodeIds: ['clip'] });
  const approve = (id: string, decision: 'approve' | 'session' | 'deny') =>
    studio.agentRuntime.approveAction(project.id, session.id, id, decision);
  const pending = async (turn: ReturnType<typeof run>) => {
    for (let i = 0; i < 500; i++) {
      const card = (await studio.agentRuntime.getSession(project.id, session.id))?.approvals?.[0];
      if (card) return card;
      if (await Promise.race([turn.then(() => true), new Promise(resolve => setTimeout(resolve, 20, false))])) break;
    }
    assert.fail('Expected confirmation, submissions: ' + JSON.stringify(state.videoSubmissions));
  };
  const currentSession = () => studio.agentRuntime.getSession(project.id, session.id);
  return { studio, project, canvas, state, workspaces, url, run, approve, pending, newSession, currentSession };
}
