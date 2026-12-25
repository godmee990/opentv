import { Hono } from 'hono';
import type { AgentRuntime } from './runtime.ts';

export function productionRoutes(agentRuntime: AgentRuntime) {
  const { providers, projectStore: store } = agentRuntime;
  const api = new Hono();
  api.get('/agent/production', async c => {
    const { targets } = await agentRuntime.production.catalog(providers);
    return c.json({ targets });
  });
  api.get('/projects/:id/agent/production', async c => {
    const id = c.req.param('id');
    return c.json(c.req.query('catalog') ? await agentRuntime.production.status(providers, id) : agentRuntime.production.summary(id));
  });
  api.post('/projects/:id/agent/production', async c => {
    const id = c.req.param('id');
    await store.getProject(id);
    if (!c.req.header('Origin')) return c.json({ error: 'Authorize in Studio.' }, 403);
    const choice = await c.req.json<import('../../shared/production.ts').ProductionChoice | null>();
    return c.json(await agentRuntime.production.status(providers, id, choice));
  });

  return api;
}
