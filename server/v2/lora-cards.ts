import { Hono } from 'hono';
import { z } from 'zod';
import { needsCard, type Lora } from '../../shared/v2/lab.ts';
import type { JobStatus } from '../../shared/v2/lora-quality.ts';
import { attachCards, fields, readCard, saveCard } from './card-store.ts';
import { LabError, labStore } from './lab-store.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter } from './llm-gateway.ts';
import { resolvePromptSlot } from './prompt-registry.ts';
import { graded } from './quality-store.ts';
import { settingsStore } from './settings.ts';

const promptSlotId = 'v2.lora_kb.extract_profile_card';
const input = z.object({
  loraId: z.string().min(1).optional(), scope: z.enum(['curated', 'installed']).default('curated'), force: z.boolean().default(false),
});

function evidence(item: Lora) {
  return JSON.stringify({
    name: item.displayName, author: item.quality?.author, tags: item.tags, category: item.category,
    triggerWords: item.triggerWords, description: item.usageGuide?.slice(0, 6000), notes: item.notes,
    strength: item.recommendedParams?.strength, samplePrompt: item.recommendedParams?.samplePrompt?.slice(0, 6000),
    examples: item.examples?.filter(e => e.prompt).slice(0, 4).map(e => ({ prompt: e.prompt?.slice(0, 6000), strength: e.strength })),
  });
}

export function cardRoutes(dir: string, send: typeof fetch) {
  const api = new Hono();
  const { loras } = labStore(dir);
  const audit = auditStore(dir);
  let job: JobStatus = { status: 'idle', processed: 0, total: 0, succeeded: 0, failed: 0 };
  let busy = false;

  async function extract(queue: Lora[]) {
    const config = settingsStore(dir).read().openrouter;
    const system = resolvePromptSlot(promptSlotId, {}, dir).effectivePrompt;
    let stop = false;
    async function next() {
      const item = queue.shift();
      if (!item) return;
      let trace: string | null = null;
      try {
        const record = await callOpenRouter(config, audit, {
          entryPoint: 'lora_kb.extract_card', promptSlotId, model: config.sensitiveModel || config.defaultModel,
          params: { temperature: 0, maxTokens: 2500, responseFormat: { type: 'json_object' } },
          messages: [{ role: 'system', text: system }, { role: 'user', text: evidence(item) }],
        }, send);
        trace = record.traceId;
        if ([401, 402, 403, 429].includes(record.httpStatus ?? 0)) stop = true;
        if (record.status !== 'ok') throw new Error([record.httpStatus, record.upstreamError?.message || record.status].join(' '));
        const raw: unknown = JSON.parse(record.rawResponse?.text ?? '');
        const data = fields.parse(Array.isArray(raw) && raw.length === 1 ? raw[0] : raw);
        saveCard(dir, item.id, data, trace, false);
        job.succeeded++;
      } catch (error) {
        job.failed++;
        job.error = String(error).slice(0, 400);
        job.traceId = trace ?? undefined;
        audit.run(db => db.prepare(`INSERT INTO v2_lora_cards(lora_id,status,trace_id,error,updated_at)
          SELECT id,'failed',?,?,? FROM v2_loras WHERE id=? ON CONFLICT(lora_id) DO UPDATE SET
          status='failed',trace_id=excluded.trace_id,error=excluded.error,updated_at=excluded.updated_at
          WHERE status!='ready'`).run(trace, job.error ?? null, new Date().toISOString(), item.id));
      }
      job.processed++;
    }
    for (let i = 0; i < 2 && !stop && queue.length; i++) await next();
    if (job.failed && !job.succeeded) stop = true;
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (!stop && queue.length) await next();
    }));
    job.status = stop ? 'stopped' : 'completed';
  }

  api.get('/extract-cards-status', c => c.json(job));
  api.put('/:id/card', async c => {
    const patch = fields.partial().parse(await c.req.json());
    if (busy) throw new LabError('Extraction running', 409);
    const { id } = loras.get(c.req.param('id'));
    const old = readCard(dir, id);
    const data = fields.parse({ ...old, ...patch });
    saveCard(dir, id, data, old?.traceId ?? null, true);
    return c.json(readCard(dir, id));
  });
  api.post('/extract-cards', async c => {
    const { loraId, scope, force } = input.parse(JSON.parse((await c.req.text()) || '{}'));
    if (busy) return c.json(job, 409);
    const items = graded(dir, loraId ? [loras.get(loraId)] : loras.list());
    attachCards(dir, items);
    if (loraId && items[0].performanceCard?.manualOverride && !force) throw new LabError('Manual card protected', 409);
    const queue = loraId ? items : items.filter(item => needsCard(item, scope, force));
    job = { status: 'running', processed: 0, total: queue.length, succeeded: 0, failed: 0 };
    busy = true;
    const work = extract(queue).catch(error => {
      job.status = 'failed';
      job.error = String(error).slice(0, 400);
    }).finally(() => { busy = false; });
    if (!loraId) return c.json(job, 202);
    await work;
    return c.json({ performanceCard: readCard(dir, loraId), ...job });
  });
  return api;
}
