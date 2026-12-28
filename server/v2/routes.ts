import { Hono } from 'hono';
import { settingsStore, publicSettings } from './settings.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter, routerModels } from './llm-gateway.ts';
import { checkH3 } from './local-h3.ts';

export function v2Routes(dir: string, send: typeof fetch = fetch) {
  const api = new Hono();
  const settings = settingsStore(dir);
  const audit = auditStore(dir);
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  api.onError(() => Response.json({ error: 'Cannot access v2 storage' }, { status: 500 }));
  api.get('/settings', c => c.json(publicSettings(settings.read())));
  api.put('/settings', async c => {
    try {
      return c.json(settings.update(await c.req.json()));
    } catch (error) {
      if (error instanceof Error && 'code' in error) throw error;
      return c.json({ error: 'Invalid settings. Re-enter the API key when changing the endpoint.' }, 400);
    }
  });
  api.get('/openrouter/models', async c => {
    try {
      return c.json({ models: await routerModels(settings.read().openrouter, send) });
    } catch {
      return c.json({ error: 'Cannot load OpenRouter models' }, 502);
    }
  });
  api.post('/openrouter/test', async c => {
    const config = settings.read().openrouter;
    const { traceId, status, httpStatus } = await callOpenRouter(config, audit, {
      entryPoint: 'settings.test', promptSlotId: null, model: config.defaultModel,
      params: { maxTokens: 32, temperature: 0 },
      messages: [{ role: 'system', text: 'This is a connectivity check.' }, { role: 'user', text: 'Reply with OK.' }],
    }, send);
    return c.json({ traceId, status, httpStatus });
  });
  api.post('/h3/health', async c => c.json(await checkH3(settings.read().localH3, send)));
  api.get('/llm-logs', c => c.json(audit.list(c.req.query())));
  api.get('/llm-logs/:traceId', c => {
    const record = audit.get(c.req.param('traceId'));
    return record ? c.json(record) : c.json({ error: 'Unknown trace' }, 404);
  });
  return api;
}
