import { ExecutionReceipt } from '../workflows/execution-guard.ts';
import { outstandingVideoOrder } from '../../shared/video-order-inputs.ts';
import type { WorkflowExecutor } from '../workflows/executor.ts';
import type { PendingProduction } from '../../shared/production.ts';
import { Hono } from 'hono';
import type { AgentRuntime } from './runtime.ts';

export function productionRoutes(agentRuntime: AgentRuntime, executor: WorkflowExecutor) {
  const { providers, projectStore: store } = agentRuntime;
  const api = new Hono();
  api.get('/agent/production', async c => {
    const { targets } = await agentRuntime.production.catalog(providers);
    return c.json({ targets });
  });
  api.get('/projects/:id/agent/production', async c => {
    const id = c.req.param('id');
    return c.json(c.req.query('catalog') || agentRuntime.production.hasSaved(id) ? await agentRuntime.production.status(providers, id) : agentRuntime.production.summary(id));
  });
  api.post('/projects/:id/agent/production', async c => {
    const id = c.req.param('id');
    await store.getProject(id);
    if (!c.req.header('Origin')) return c.json({ error: 'Authorize in Studio.' }, 403);
    const choice = await c.req.json<import('../../shared/production.ts').ProductionChoice | null>();
    return c.json(await agentRuntime.production.status(providers, id, choice));
  });

  api.post('/projects/:id/agent/production/reconcile', async c => {
    if (!c.req.header('Origin')) return c.json({ error: 'Verify in Studio.' }, 403);
    const id = c.req.param('id');
    const { canvasId, nodeId, jobId, verifiedFailed } = await c.req.json<PendingProduction & { verifiedFailed: boolean }>();
    const pending = agentRuntime.production.summary(id).pending;
    const conflict = () => c.json({ error: 'Check the current job in Studio.' }, 409);
    if (verifiedFailed !== true || !pending || pending.canvasId !== canvasId || pending.nodeId !== nodeId ||
        pending.jobId !== jobId || !/^job-[a-z0-9-]+$/i.test(jobId)) return conflict();
    const project = await store.getProject(id);
    const canvas = await store.getCanvas(id, canvasId);
    const data = canvas.nodes.find(n => n.id === nodeId)?.data;
    if (!data || data.lastJobId !== jobId || data.status !== 'error' || data.batchWarning ||
        outstandingVideoOrder(project, canvasId, nodeId) || agentRuntime.hasActiveTurns ||
        executor.listJobs(id).some(job => ['queued', 'running', 'waiting'].includes(job.status))) return conflict();
    new ExecutionReceipt(project.rootDir, canvasId, nodeId).archiveVerifiedFailure(jobId);
    agentRuntime.production.reconciled(id);
    return c.json(agentRuntime.production.summary(id));
  });
  return api;
}
