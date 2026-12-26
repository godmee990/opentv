import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { stream } from 'hono/streaming';
import * as z from 'zod';
import { labEfforts, parameterLimits, type LabEffort, type LabError, type LabEvent, type LabModel, type LabRequest, type LabTurn } from '../shared/model-lab.ts';
import { labHistory } from './model-lab-history.ts';
import { compatibleFetch, generateByokText } from './providers/compatible.ts';
import type { ProviderService } from './providers/store.ts';
import { readBoundedResponse } from './projects/prism-templates.ts';
import { openRouterUrl as baseUrl } from './providers/openrouter.ts';

export { baseUrl as openRouterUrl, catalog as openRouterTextModels };
const requestSchema = z.strictObject({
  prior: z.int().nonnegative().optional(),
  turnId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  effort: z.enum(labEfforts).optional(),
  model: z.string().min(1).max(256),
  system: z.string().max(32768),
  temperature: z.number().min(0).max(parameterLimits.temperature[1]).optional(),
  top_p: z.number().min(0).max(parameterLimits.top_p[1]).optional(),
  max_tokens: z.int().positive().max(parameterLimits.max_tokens[1]).optional(),
  messages: z.array(z.strictObject({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(131072).refine(text => !!text.trim()),
  })).min(1).max(101).refine(rows => rows.length % 2 === 1 &&
    rows.every((row, i) => row.role === (i % 2 ? 'assistant' : 'user'))),
});

const modelSchema = z.object({
  id: z.string().min(1), canonical_slug: z.string().nullish(), name: z.string(),
  architecture: z.object({ input_modalities: z.array(z.string()), output_modalities: z.array(z.string()) }),
  context_length: z.number().nullish(),
  supported_parameters: z.array(z.string()).nullish(),
  reasoning: z.object({ mandatory: z.boolean().optional(), supported_efforts: z.array(z.string()).nullish() }).nullish(),
  pricing: z.record(z.string(), z.unknown()).nullish(),
});

function choices(row: z.infer<typeof modelSchema>): LabEffort[] | undefined {
  if (!row.reasoning && !row.supported_parameters?.includes('reasoning')) return;
  const levels = row.reasoning?.supported_efforts;
  const options = labEfforts.filter(e => e !== 'default' && e !== 'enabled' && e !== 'none' &&
    (levels === null || levels?.includes(e)));
  const result: LabEffort[] = row.reasoning?.mandatory || row.reasoning == null ? [] : ['none'];
  result.push(...options);
  if (result.length === 1 && result[0] === 'none') result.push('enabled');
  return [...result, 'default'];
}

async function catalog(signal: AbortSignal, includeCanonical = false) {
  const response = await compatibleFetch(baseUrl + '/models', {
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  const bytes = await readBoundedResponse(response, 16 * 1024 * 1024);
  const rows = z.object({ data: z.array(z.unknown()) }).parse(JSON.parse(bytes.toString()));
  const models: (LabModel & { canonical?: string })[] = [];
  for (const item of rows.data) {
    const row = modelSchema.safeParse(item).data;
    if (!row?.architecture.input_modalities.includes('text') ||
        !row.architecture.output_modalities.includes('text')) continue;
    const price = row.pricing;
    const input = Number(price?.prompt), output = Number(price?.completion);
    const known = price?.prompt != null && price.completion != null &&
      Number.isFinite(input + output) && input >= 0 && output >= 0;
    models.push({
      ...(includeCanonical && row.canonical_slug && { canonical: row.canonical_slug }),
      id: row.id, name: row.name, parameters: row.supported_parameters ?? [], efforts: choices(row),
      context: row.context_length ?? undefined,
      free: known && Object.values(price).every(v => v != null && String(v).trim() && Number(v) === 0),
      prices: known ? [input * 1e6, output * 1e6] : undefined,
    });
  }
  return models;
}

function providerFailure(status?: number): LabError {
  switch (status) {
    case 401: case 403: return 'auth';
    case 408: case 504: return 'timeout';
    case 402: return 'credits';
    case 429: return 'rate';
    case 400: case 422: return 'unsupported';
    case 404: case 503: return 'unavailable';
    default: return 'network';
  }
}

export function modelLabRoutes(providers: Pick<ProviderService, 'getAgentProviderApiKey'>, root?: string) {
  const app = new Hono();
  const history = root && labHistory(root);
  if (history) {
    app.use('/sessions/*', async (c, next) => {
      c.header('Cache-Control', 'no-store');
      await next();
    });
    app.post('/sessions/search', bodyLimit({ maxSize: 4096 }), async c => {
      let value: unknown;
      try {
        value = await c.req.json();
      } catch {
        return c.json({ error: 'invalid' }, 400);
      }
      const query = z.string().max(512).safeParse(value);
      if (!query.success) return c.json({ error: 'invalid' }, 400);
      return c.json(history.search(query.data.trim()));
    });
    app.get('/sessions/:id', c => c.json(history.read(c.req.param('id'))));
    app.delete('/sessions/:id', c => {
      history.remove(c.req.param('id'));
      return c.json({ ok: true });
    });
  }
  async function credential() {
    try {
      const apiKey = await providers.getAgentProviderApiKey({ id: 'openrouter', kind: 'openai-compatible', baseUrl });
      return { apiKey };
    } catch {
      return { error: 'configure' };
    }
  }
  app.get('/models', async c => {
    try {
      const models = await catalog(c.req.raw.signal);
      return c.json({ configured: Boolean((await credential()).apiKey), models });
    } catch {
      return c.json({ error: 'network' }, 502);
    }
  });
  app.post('/chat', bodyLimit({ maxSize: 1024 * 1024, onError: c => c.json({ error: 'invalid' }, 413) }), async c => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'invalid' }, 400);
    }
    const parsed = requestSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'invalid' }, 400);
    const body: LabRequest = parsed.data;
    const { apiKey } = await credential();
    if (!apiKey) return c.json({ error: 'configure' }, 409);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, c.req.raw.signal, AbortSignal.timeout(180000)]);
    c.header('Content-Type', 'application/x-ndjson');
    c.header('Cache-Control', 'no-store');
    return stream(c, async out => {
      out.onAbort(() => controller.abort());
      const emit = async (event: LabEvent) => { await out.write(JSON.stringify(event) + '\n'); };
      const turn: LabTurn = { id: body.turnId ?? crypto.randomUUID(), updated: Date.now(), status: 'interrupted',
        question: body.messages.at(-1)!.content, model: body.model, answer: '' };
      const save = body.sessionId && history
        ? history.writer(body.sessionId, body.prior ?? (body.messages.length - 1) / 2) : undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      function checkpoint() {
        timer = undefined;
        if (!save || !turn.answer.trim()) return true;
        turn.updated = Date.now();
        try {
          return save(turn);
        } catch {
          console.warn('Model lab history checkpoint failed');
          return false;
        }
      }
      let error: LabError = 'network';
      try {
        const model = (await catalog(signal)).find(m => m.id === body.model);
        if (!model) { turn.status = 'unavailable'; return; }
        const effort = body.effort ?? model.efforts?.[0];
        if (effort && !model.efforts?.includes(effort)) { turn.status = 'unsupported'; return; }
        const reasoning = !effort || effort === 'default' ? undefined
          : effort === 'none' || effort === 'enabled' ? { enabled: effort === 'enabled' } : { effort };
        const params = Object.keys(parameterLimits).filter(k => Object.hasOwn(body, k));
        if (params.some(k => !model.parameters.includes(k))) { turn.status = 'unsupported'; return; }
        turn.effort = effort;
        const answer = await generateByokText({
          stopAtDone: true,
          baseUrl, apiKey, signal, redirect: 'error', model: body.model,
          messages: body.system.trim() ? [{ role: 'system', content: body.system }, ...body.messages] : body.messages,
          temperature: body.temperature, maxTokens: body.max_tokens,
          openRouter: params.length || reasoning ? { top_p: body.top_p, reasoning, provider: { require_parameters: true } } : undefined,
          onDelta(delta) {
            signal.throwIfAborted();
            const first = !turn.answer.trimStart();
            turn.answer += delta;
            if (first) checkpoint();
            else if (save && !timer) timer = setTimeout(checkpoint, 500);
            return emit({ delta });
          },
          httpError(status, payload) {
            const code = (payload as { error?: { code?: unknown } })?.error?.code;
            if (code === 'content_filter' || code === 'content_policy_violation') error = 'content_filter';
            else if (status || [400, 401, 402, 403, 404, 408, 422, 429, 503, 504].includes(Number(code))) {
              error = providerFailure(status ?? Number(code));
            } else error = 'error';
            return new Error(error);
          },
        });
        const finish = answer.finishReason;
        if (finish === 'content_filter' || finish === 'length' || finish === 'error') turn.status = finish;
        else if (!turn.answer.trim()) turn.status = 'empty';
        else if (finish === 'stop' || finish === '[DONE]') turn.status = finish === 'stop' ? 'stop' : 'done';
      } catch (cause) {
        turn.status = cause instanceof Error && cause.name === 'TimeoutError' ? 'timeout' : error;
      } finally {
        clearTimeout(timer);
        if (signal.aborted) turn.status = signal.reason?.name === 'TimeoutError' ? 'timeout' : 'stopped';
        const saved = checkpoint();
        controller.abort();
        const result: LabEvent = turn.status === 'stop' ? { done: true }
          : turn.status === 'done' ? { done: true, finish: 'done' } : { error: turn.status };
        if (!saved) result.unsaved = true;
        await emit(result);
      }
    });
  });
  return app;
}
