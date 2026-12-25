import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectStore } from '../server/projects/store.ts';
import { computeStructuralCanvasRevision, TurnGuard } from '../server/agents/turn-guard.ts';

test('agent keeps a new layout exactly once but rejects reordered sources and model edits', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'layout' });
  const ids = [project.id, canvas.id] as const;
  for (const [i, id] of ['a', 'b', 'v'].entries()) {
    await store.addNode(...ids, { id, type: i === 2 ? 'video' : 'image', position: { x: i * 100, y: 0 }, data: {} });
  }
  const initial = await store.getCanvas(...ids);
  const guard = new TurnGuard({ projectId: project.id, canvasId: canvas.id, revision: initial.revision!,
    structuralRevision: computeStructuralCanvasRevision(initial), mode: 'auto', initialNodeIds: [],
    requiredProviderIds: {}, selectedNodeIds: [] }, '');
  const moved = await store.updateNode(...ids, 'a', { position: { x: 5, y: 1 } });
  let calls = 0;
  const write = () => guard.invoke(store, 'update_node', { nodeId: 'v' }, async () => {
    calls++;
    return store.updateNode(...ids, 'v', { data: { prompt: 'test' } }, { expectedRevision: guard.binding.revision });
  });
  assert.deepEqual((await write()).canvas.nodes[0].position, { x: 5, y: 1 });
  await store.updateNode(...ids, 'v', { data: { model: 'changed' } });
  await assert.rejects(write, /revision conflict/);
  assert.equal(calls, 1);
  const graph = moved.canvas;
  graph.edges = ['a', 'b'].map(source => ({ id: source, source, target: 'v' }));
  const before = computeStructuralCanvasRevision(graph);
  graph.nodes[0].position.x = 300;
  assert.notEqual(computeStructuralCanvasRevision(graph), before);
});
