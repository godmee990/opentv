import { referenceGuidance, rolePolicy } from './reference-guidance.ts';
import { batchRoutes } from './batch-eval.ts';
import { cardCatalog } from './card-store.ts';
import { cardRoutes } from './lora-cards.ts';
import { qualityRoutes } from './quality-store.ts';
import { outputSize, qualityKeys } from '../../shared/v2/quality.ts';
import { directorRoutes } from './director-studio.ts';
import { randomUUID } from 'node:crypto';
import { lstatSync, rmSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { buildRef2vaManifest, expansionModel, orderAssets, type LoraRun, type ReferenceAsset, type Render, type Shot, type Lora } from '../../shared/v2/lab.ts';
import { labStore, LabError, loraInput, assetInput, review, strength } from './lab-store.ts';
import { auditStore } from './llm-audit-store.ts';
import { settingsStore } from './settings.ts';
import { stage, timing } from './progress.ts';
import { installRoutes } from './install-routes.ts';
import { syncCatalog } from './catalog.ts';
import { beginRender } from './runpod-activity.ts';
import { discover, h3Summary, submission, renderStep } from './h3-render.ts';
import { resolvePromptSlot } from './prompt-registry.ts';
import { callOpenRouter } from './llm-gateway.ts';

const shot = z.object({
  loraId: z.string(), assetIds: z.array(z.string()).min(1).max(12), userDraft: z.string().default(''),
  jobType: z.enum(['standard', 'replacement']).default('standard'),
  contentMode: z.enum(['normal', 'sensitive']).default('normal'),
});
const render = shot.extend({
  finalPrompt: z.string().refine(text => !!text.trim()), loraStrength: strength, seed: z.int().nonnegative(),
  steps: z.int().positive().optional(), cfg: z.number().optional(),
  qualityPreset: z.enum(qualityKeys).default('fast'), durationSec: z.int().min(1).max(15).default(15),
  llmTraceId: z.string().nullable().default(null), reusedPromptFromRunId: z.string().nullable().default(null),
});
const formats = new Map(Object.entries({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
}));

export function labRoutes(dir: string, configDir: string, send: typeof fetch, home?: string) {
  const api = new Hono();
  const { loras, assets, runs, upsert, selected } = labStore(dir);
  const settings = settingsStore(dir);
  const { expand, submit, advance, active, expanding } = labEngine(dir, configDir, send);
  api.onError((error, c) => {
    if (error instanceof LabError) return c.json({ error: error.message }, error.status);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: 'Invalid lab input' }, 400);
    return c.json({ error: 'Cannot access LoRA Lab storage or bridge' }, 500);
  });
  api.route('/loras', cardRoutes(dir, send));
  api.route('/loras', qualityRoutes(dir, configDir, send));
  const installs = installRoutes(dir, configDir, send, home);
  api.route('/', installs);
  api.post('/loras/sync', async c => {
    const names = await discover(settings.read().localH3, send);
    return c.json(syncCatalog(dir, configDir, settings.read().localH3, names));
  });
  api.post('/loras', async c => c.json(cardCatalog(dir, [upsert(loraInput.parse(await c.req.json()))])[0]));
  api.put('/loras/:id', async c => c.json(cardCatalog(dir, [upsert(loraInput.parse(await c.req.json()), c.req.param('id'))])[0]));
  api.on('GET', ['/assets', '/lora-test/assets'], c => c.json(orderAssets(assets.list())));
  api.post('/assets', bodyLimit({ maxSize: 256 * 1024 ** 2 }), async c => {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof File) || !file.size) throw new LabError('Missing reference');
    const id = randomUUID();
    const fileName = basename(file.name);
    const ext = extname(fileName).toLowerCase();
    const mimeType = formats.get(ext);
    if (!mimeType) throw new LabError('Unsupported reference format');
    const input = assetInput.parse({
      notes: form.get('notes') ?? undefined, slotRole: form.get('slotRole'), label: form.get('label') ?? fileName,
      enabledByDefault: form.get('enabledByDefault') !== 'false', sortOrder: Number(form.get('sortOrder')),
    });
    const storagePath = join('assets', id + ext);
    await mkdir(join(dir, 'assets'), { recursive: true });
    await writeFile(join(dir, storagePath), file.stream());
    return c.json(assets.save(id, {
      ...input, id, storagePath, fileName, mimeType, byteSize: file.size, createdAt: new Date().toISOString(),
      mediaKind: mimeType.startsWith('image/') ? 'image' : 'video',
    }));
  });
  api.on('PUT', ['/assets/:id', '/lora-test/assets/:id'], async c => {
    const patch = assetInput.partial().parse(await c.req.json());
    const item = assets.get(c.req.param('id'));
    return c.json(assets.save(item.id, { ...item, ...patch }));
  });
  api.delete('/assets/:id', async c => {
    const item = assets.get(c.req.param('id'));
    await rm(join(dir, item.storagePath), { force: true });
    assets.remove(item.id);
    return c.json({ ok: true });
  });
  api.get('/assets/:id/file', (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    return serveStatic({ root: dir, path: assets.get(c.req.param('id')).storagePath })(c, next);
  });

  api.get('/lora-test/expand/:id', c => c.json({ requesting: expanding.has(c.req.param('id')) }));
  api.post('/lora-test/expand', async c => {
    const input = shot.extend({ includeTriggerWords: z.boolean().default(true), userDraft: z.string().trim().min(1) }).parse(await c.req.json());
    const lora = loras.requireActive(input.loraId);
    const files = selected(input.assetIds);
    return c.json(await expand(input, files, lora, c.req.header('X-Expansion-Id')));
  });
  api.post('/lora-test/render', async c => {
    const input = render.parse(await c.req.json());
    const lora = loras.requireActive(input.loraId);
    const files = selected(input.assetIds);
    input.assetIds = files.map(file => file.id);
    if (input.reusedPromptFromRunId) {
      const previous = runs.get(input.reusedPromptFromRunId);
      if (previous.loraId !== input.loraId || previous.finalPrompt !== input.finalPrompt) throw new LabError('Prompt mismatch');
      input.llmTraceId = previous.llmTraceId;
    }
    return c.json(await submit({ ...input, ...outputSize(input.qualityPreset) }, files, lora));
  });
  api.route('/batch-evals', batchRoutes(dir, send, { submit, advance, install: installs.install, downloadPercent: installs.downloadPercent }));
  const director = directorRoutes(dir, send, { expand, submit, advance: (run, signal) => advance(run, undefined, signal), install: installs.install });
  api.route('/director-studio', director);
  api.route('/director', director);
  const path = '/lora-test/runs';
  api.get(path, c => {
    const { loraId, rating, status } = c.req.query();
    const rows = loraId ? runs.list(" WHERE json_extract(record,'$.loraId')=?", loraId) : runs.list();
    return c.json(rows.map(timing).filter(row => (!rating || row.rating === rating) && (!status || row.status === status)));
  });
  api.get('/lora-test/runs/:id', async c => {
    const run = runs.get(c.req.param('id'));
    return c.json(timing(run.status === 'running' || run.status === 'queued' ? await advance(run) : run));
  });
  api.put('/lora-test/runs/:id', async c => {
    const patch = review.partial().parse(await c.req.json());
    const run = runs.get(c.req.param('id'));
    if (active.has(run.runId)) throw new LabError('Run busy', 409);
    return c.json(runs.save(run.runId, { ...run, ...patch, updatedAt: new Date().toISOString() }));
  });
  api.delete('/lora-test/runs/:id', c => {
    const id = c.req.param('id');
    const run = runs.get(id);
    if (active.has(run.runId) || ['queued', 'running'].includes(run.status)) throw new LabError('Run busy', 409);
    const video = join('videos', id + '.mp4');
    if (z.uuid().safeParse(id).success && run.outputVideoPath === video &&
      lstatSync(join(dir, 'videos'), { throwIfNoEntry: false })?.isDirectory()) {
      rmSync(join(dir, video), { force: true });
    }
    runs.remove(id);
    return c.json({ ok: true });
  });
  api.get('/lora-test/runs/:id/video', (c, next) => {
    const path = runs.get(c.req.param('id')).outputVideoPath;
    if (!path) throw new LabError('No video', 404);
    return serveStatic({ root: dir, path })(c, next);
  });
  return api;
}

export function labEngine(dir: string, configDir: string, send: typeof fetch) {
  const { runs } = labStore(dir);
  const settings = settingsStore(dir);
  const audit = auditStore(dir);
  const expanding = new Set<string>();
  async function expand(input: Shot & { includeTriggerWords: boolean }, files: ReferenceAsset[], lora?: Lora, requestId?: string) {
    const assetManifest = buildRef2vaManifest(files);
    const config = settings.read().openrouter;
    const model = expansionModel(config, input.contentMode);
    const promptSlotId = 'v2.ref2va.' + input.jobType;
    const activeSlotIds = [promptSlotId];
    if (input.contentMode === 'sensitive') activeSlotIds.push('v2.ref2va.sensitive_framing');
    const system = activeSlotIds.map(id => resolvePromptSlot(id, {}, dir).effectivePrompt).join('\n\n');
    const text = ['USER DIRECTION', input.userDraft,
      ...(input.includeTriggerWords && lora?.triggerWords.trim() ? ['LoRA trigger words: ' + lora.triggerWords] : []),
      'LoRA notes: ' + (lora?.notes ?? ''), 'Reference manifest:', ...assetManifest.map(a => referenceGuidance(a) + ' ' + a.name)].join('\n');
    const attachments = assetManifest.map(({ kind, name, refTag, mimeType, byteSize }) => ({ kind, name, refTag, mimeType, byteSize }));
    const media = await Promise.all(files.map(async file =>
      'data:' + file.mimeType + ';base64,' + await readFile(join(dir, file.storagePath), 'base64')));
    if (requestId) expanding.add(requestId);
    const result = await callOpenRouter(config, audit, {
      entryPoint: 'lora-test.expand', model: model.modelUsed, promptSlotId, activeSlotIds,
      params: { temperature: 0.3, maxTokens: 4096 },
      messages: [{ role: 'system', text: assetManifest.some(a => a.role === 'pose') ? system + '\n' + rolePolicy : system }, { role: 'user', text, attachments }],
    }, send, media).finally(() => { if (requestId) expanding.delete(requestId); });
    const { traceId, status, httpStatus, upstreamError } = result;
    return { traceId, status, httpStatus, upstreamError, ...model, promptSlotId, activeSlotIds, assetManifest,
      expandedPrompt: status === 'ok' ? result.rawResponse?.text ?? '' : '' };
  }

  const active = new Set<string>();
  async function advance(run: LoraRun, submit?: () => Promise<FormData>, signal?: AbortSignal) {
    if (active.has(run.runId)) return run;
    const finish = beginRender(dir);
    active.add(run.runId);
    try {
      const poll: typeof fetch = signal ? (url, init) => send(url, { ...init,
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal }) : send;
      await renderStep(settings.read().localH3, dir, poll, run, await submit?.(), () => {
        if (!signal?.aborted) runs.save(run.runId, run);
      });
    } catch (error) {
      run.status = 'failed';
      stage(run, 'failed');
      run.error = error instanceof LabError ? error.message : 'H3 request failed';
    } finally {
      active.delete(run.runId);
      finish();
    }
    if (signal?.aborted) return runs.get(run.runId);
    run.updatedAt = new Date().toISOString();
    run.latencyMs = Date.now() - Date.parse(run.createdAt);
    return runs.save(run.runId, timing(run));
  }
  async function submit(input: Render, files: ReferenceAsset[], lora?: Lora, signal?: AbortSignal) {
    const log = input.llmTraceId ? audit.get(input.llmTraceId) : null;
    if (input.llmTraceId && (!log || !['lora-test.expand', 'batch_eval.draft_from_card', 'director.sequence_expand', 'director.continuity_polish'].includes(log.entryPoint) || log.status !== 'ok')) throw new LabError('Invalid expansion trace');
    const payload = h3Summary(input, files, lora?.installedFileName ?? lora?.fileName ?? '');
    const now = new Date().toISOString();
    const runId = randomUUID();
    const run = runs.save(runId, {
      ...input, runId, loraFileName: payload.loras[0]?.name ?? '', assetManifestJson: JSON.stringify(buildRef2vaManifest(files)),
      h3PayloadSummaryJson: JSON.stringify(payload), promptSlotId: log?.promptSlotId ?? null, modelUsed: log?.model ?? null,
      stage: 'submitting', status: 'queued', h3JobId: null, outputVideoPath: null, outputVideoUrl: null, error: null, rating: null, notes: '',
      latencyMs: 0, createdAt: now, updatedAt: now,
    });
    return advance(run, async () => {
      const body = await submission(settings.read().localH3, configDir, dir, send, payload, files, lora);
      signal?.throwIfAborted();
      return body;
    });
  }
  return { expand, submit, advance, active, expanding };
}
