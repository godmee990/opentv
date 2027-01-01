import { runPodManager } from './runpod-manager.ts';
import { studioAccess } from './auth-gate.ts';
import { canvasAdultRoutes } from './canvas-adult.ts';
import type { ProjectStore } from '../projects/store.ts';
import { actionRoutes } from './action-routes.ts';
import { z } from 'zod';
import { definitions, edges, promptStore, resolvePromptSlot, stages, withPromptDirectory } from './prompt-registry.ts';
import { Hono } from 'hono';
import { settingsStore, publicSettings } from './settings.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter, routerModels } from './llm-gateway.ts';
import { checkH3 } from './local-h3.ts';
import { labRoutes } from './lab-routes.ts';

export function studioApp(dir: string, configDir = dir, env: NodeJS.ProcessEnv = {}, store?: ProjectStore) {
  const app = new Hono();
  app.use('*', (_, next) => withPromptDirectory(dir, next));
  const home = env.HOMEDRIVE && env.HOMEPATH ? env.HOMEDRIVE + env.HOMEPATH : env.HOME;
  const compute = runPodManager(dir, fetch, { env, configDir });
  return { app, compute, mountAuth: studioAccess(app, dir), studio: v2Routes(dir, fetch, configDir, home, store, compute) };
}

export function v2Routes(dir: string, send: typeof fetch = fetch, configDir = dir, home?: string, store?: ProjectStore,
  compute = runPodManager(dir, send, { home, configDir })) {
  const api = new Hono();
  const settings = settingsStore(dir);
  const audit = auditStore(dir);
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  api.onError(() => Response.json({ error: 'Cannot access v2 storage' }, { status: 500 }));
  api.route('/runpod', compute.api);
  api.get('/creative-defaults', c => {
    const { openrouter: { defaultModel, sensitiveModel }, localH3: { defaults } } = settings.read();
    return c.json({ openrouter: { defaultModel, sensitiveModel }, localH3: { defaults } });
  });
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
  const prompts = promptStore(dir);
  api.get('/prompts', c => c.json({ stages, edges, slots: prompts.list() }));
  api.use('/prompts/:slotId/*', async (c, next) => definitions.has(c.req.param('slotId'))
    ? next() : c.json({ error: 'Unknown prompt slot' }, 404));
  api.put('/prompts/:slotId', async c => {
    const id = c.req.param('slotId');
    if (!definitions.has(id)) return c.json({ error: 'Unknown prompt slot' }, 404);
    const parsed = z.object({
      customText: z.string().refine(value => !!value.trim()), note: z.string().optional(),
    }).safeParse(await c.req.json().catch(error => ({ invalidJson: String(error) })));
    if (!parsed.success) return c.json({ error: 'Expected non-empty customText and optional note' }, 400);
    return c.json(prompts.update(id, parsed.data.customText, parsed.data.note));
  });
  api.post('/prompts/:slotId/reset', c => c.json(prompts.update(c.req.param('slotId'))));
  for (const action of ['preview', 'test'] as const) {
    api.post(`/prompts/:slotId/${action}` as const, async c => {
      const id = c.req.param('slotId');
      const body = await c.req.text();
      const parsed = z.object({
        variables: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
        userMessage: z.string().optional(),
      }).strict().safeParse(body ? await new Response(body).json().catch(error => ({ invalidJson: String(error) })) : {});
      if (!parsed.success) return c.json({ error: 'Invalid sample variables' }, 400);
      const preview = resolvePromptSlot(id, parsed.data.variables, dir);
      if (action === 'preview') return c.json(preview);
      const config = settings.read().openrouter;
      const { traceId, status, httpStatus, rawResponse } = await callOpenRouter(config, audit, {
        entryPoint: 'director.prompt_test', promptSlotId: id,
        model: id === 'opentv.agent.adult' && config.adultAgentModel ||
          definitions.get(id)?.group === 'v2_sensitive' && config.sensitiveModel || config.defaultModel,
        params: { maxTokens: 512, temperature: 0 },
        messages: [{ role: 'system', text: preview.effectivePrompt },
          { role: 'user', text: parsed.data.userMessage || 'A traveler arrives at a station at dawn.' }],
      }, send);
      return c.json({ traceId, status, httpStatus, preview: rawResponse?.text.slice(0, 500) ?? '' });
    });
  }
  api.route('/canvas-adult', canvasAdultRoutes(dir, send, store));
  api.route('/actions', actionRoutes(dir, send));
  api.route('/', labRoutes(dir, configDir, send, home));
  return api;
}
