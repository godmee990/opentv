import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Hono } from 'hono';
import { z } from 'zod';
import { benchmarkCandidates, canRetryItem, type Batch, type BatchItem } from '../../shared/v2/batch-eval.ts';
import { orderAssets, type LoraRun, type Transfer } from '../../shared/v2/lab.ts';
import { qualityKeys, outputSize } from '../../shared/v2/quality.ts';
import { beginRender } from './runpod-activity.ts';
import { batchStore } from './batch-store.ts';
import { prepareBatch } from './batch-prepare.ts';
import { extractFrames, readFrame } from './batch-frames.ts';
import { shotReferences, type Engine } from './director-studio.ts';
import { actionStore } from './action-store.ts';
import { cardCatalog } from './card-store.ts';
import { labStore, LabError, strength } from './lab-store.ts';

const input = z.object({
  title: z.string().trim().min(1).optional(), mode: z.enum(['lora_only', 'with_action']).default('lora_only'),
  loraIds: z.array(z.string()).optional(), preset: z.enum(['installed', 'curated']).optional(), poseId: z.string().optional(),
  qualityPreset: z.enum(qualityKeys).default('fast'), durationSec: z.int().min(1).max(15).default(5),
  seed: z.int().nonnegative().default(() => randomInt(2 ** 32)), autoInstall: z.boolean().default(false),
  includeTriggerWords: z.boolean().default(true),
});
const patch = z.object({ included: z.boolean(), draftZh: z.string(), ref2vaPromptEn: z.string(), loraStrength: strength }).partial();

interface QueueEngine extends Pick<Engine, 'submit'> {
  advance: (run: LoraRun) => Promise<LoraRun>;
  install: (id: string) => Transfer;
  downloadPercent: (id: string) => number | undefined;
}

export function batchRoutes(dir: string, send: typeof fetch, engine: QueueEngine) {
  const api = new Hono();
  const store = batchStore(dir);
  const { assets, loras, runs } = labStore(dir);
  type Phase = 'running' | 'preparing';
  const jobs: Partial<Record<Phase, { id: string; controller: AbortController }>> = {};
  function launch(id: string, phase: Phase, work: (signal: AbortSignal) => Promise<void>) {
    const controller = new AbortController();
    const finish = phase === 'running' ? beginRender(dir) : undefined;
    store.status(id, phase);
    jobs[phase] = { id, controller };
    void work(controller.signal).catch(() => store.status(id, 'failed')).finally(() => {
      finish?.();
      delete jobs[phase];
      if (controller.signal.aborted) store.status(id, 'cancelled');
    });
  }
  function job(id: string) {
    return Object.values(jobs).find(j => j.id === id);
  }
  function withProgress(batch: Batch) {
    for (const item of batch.items) {
      if (item.status === 'installing') item.downloadPercent = engine.downloadPercent(item.loraId);
      if (item.status === 'rendering' && item.runId) {
        const { stage, progressPercent, currentStep, totalSteps, createdAt } = runs.get(item.runId);
        item.run = { stage, progressPercent, currentStep, totalSteps, createdAt };
      }
    }
    return batch;
  }
  api.get('/', c => c.json(store.list().map(withProgress)));
  api.get('/frames/:runId/:index', async c => new Response(
    new Uint8Array(await readFrame(dir, c.req.param('runId'), c.req.param('index'))), { headers: { 'Content-Type': 'image/jpeg' } }));
  api.post('/', async c => {
    const data = input.parse(await c.req.json());
    const explicit = new Map(data.loraIds?.map(id => [id, loras.requireActive(id)]));
    const ids = data.preset ? benchmarkCandidates(cardCatalog(dir, loras.active()), data.preset).map(i => i.id) : data.loraIds;
    if (!ids?.length) throw new LabError('Select LoRAs');
    const refs = orderAssets(assets.list()).filter(a => a.enabledByDefault && a.mediaKind === 'image');
    const selectedAssetIds = ['male', 'female'].map(role => {
      const asset = refs.find(a => a.slotRole === role);
      if (!asset) throw new LabError('Enable male and female reference images in LoRA Lab');
      return asset.id;
    });
    const batchId = randomUUID();
    const now = new Date().toISOString();
    const poses = data.mode === 'with_action' ? actionStore(dir).list() : [];
    const items = [...new Set(ids)].map((loraId, sortOrder): BatchItem => {
      const lora = explicit.get(loraId) ?? loras.requireActive(loraId);
      const pose = poses.find(p => data.poseId ? p.poseId === data.poseId : p.bindings.some(b => b.loraId === loraId));
      const image = pose?.images.find(i => ['front', 'standard'].includes(i.angleEn)) ?? pose?.images[0];
      if (data.mode === 'with_action' && image?.downloadStatus !== 'downloaded') throw new LabError('Missing standard pose angle');
      const item: BatchItem = {
        itemId: randomUUID(), batchId, sortOrder, loraId, loraFileName: lora.fileName, loraStrength: lora.defaultStrength,
        poseId: pose?.poseId ?? null, poseImageId: image?.imageId ?? null, selectedAssetIds,
        includeTriggerWords: data.includeTriggerWords, included: true, draftZh: '', draftTraceId: null,
        ref2vaPromptEn: '', ref2vaPromptZh: '', expandTraceId: null, runId: null, frames: [],
        status: 'pending', error: null, createdAt: now, updatedAt: now,
      };
      if (pose) shotReferences(dir, item);
      return item;
    });
    return c.json(store.create({ batchId, title: data.title ?? now.slice(0, 19).replace('T', ' '), mode: data.mode,
      ...outputSize(data.qualityPreset), seed: data.seed, autoInstall: data.autoInstall, durationSec: data.durationSec,
      createdAt: now, updatedAt: now, items, status: 'draft' }));
  });
  api.get('/:id', c => c.json(withProgress(store.get(c.req.param('id')))));
  function editable(id: string) {
    if (job(id)) throw new LabError('Batch busy', 409);
    return store.get(id);
  }
  api.post('/:id/include-all', async c => {
    const { included } = z.object({ included: z.boolean() }).parse(await c.req.json());
    return c.json(store.includeAll(c.req.param('id'), included));
  });
  api.post('/:id/cancel', c => {
    const b = store.get(c.req.param('id'));
    if (b.status === 'cancelled') return c.json(b);
    if (!['preparing', 'running', 'cancelling'].includes(b.status)) throw new LabError('Batch inactive', 409);
    const current = job(b.batchId);
    current?.controller.abort();
    return c.json(store.cancel(b.batchId, !!current));
  });
  api.delete('/:id', c => {
    store.remove(editable(c.req.param('id')).batchId);
    return c.json({ ok: true });
  });
  function find(b: Batch, id: string) {
    const item = b.items.find(i => i.itemId === id);
    if (!item) throw new LabError('Unknown item', 404);
    return item;
  }
  api.put('/:id/items/:item', async c => {
    const change = patch.parse(await c.req.json());
    const item = find(editable(c.req.param('id')), c.req.param('item'));
    if (item.status === 'succeeded') throw new LabError('Already rendered', 409);
    store.save({ ...item, ...change });
    return c.json(store.get(item.batchId));
  });
  api.post('/:id/prepare', c => {
    const b = editable(c.req.param('id'));
    if (jobs.preparing || !b.items.some(i => i.included && i.status === 'pending')) throw new LabError('No available draft slot', 409);
    launch(b.batchId, 'preparing', signal => prepareBatch(dir, send, store, b, signal));
    return c.json(store.get(b.batchId), 202);
  });
  async function render(b: Batch, i: BatchItem, signal: AbortSignal) {
    i.error = null;
    try {
      let lora = loras.requireActive(i.loraId);
      if (lora.installStatus !== 'installed') {
        if (!b.autoInstall) throw new LabError('LoRA not installed');
        i.status = 'installing';
        store.save(i);
        const transfer = engine.install(i.loraId);
        while (transfer.status === 'downloading') await delay(1000, undefined, { signal });
        signal.throwIfAborted();
        if (transfer.status !== 'installed') throw new LabError(transfer.error || 'Install failed');
        lora = loras.requireActive(i.loraId);
      }
      i.status = 'rendering';
      store.save(i);
      const files = shotReferences(dir, i);
      let run = await engine.submit({
        loraId: i.loraId, assetIds: files.map(a => a.id), jobType: 'standard', contentMode: 'sensitive',
        userDraft: i.draftZh, finalPrompt: i.ref2vaPromptEn, loraStrength: i.loraStrength, seed: b.seed,
        ...outputSize(b.qualityPreset), durationSec: b.durationSec, llmTraceId: i.draftTraceId, reusedPromptFromRunId: null,
      }, files, lora, signal);
      i.runId = run.runId;
      store.save(i);
      while (run.status === 'queued' || run.status === 'running') {
        await delay(1000, undefined, { signal });
        run = runs.get(run.runId);
        if (run.status === 'queued' || run.status === 'running') run = await engine.advance(run);
      }
      signal.throwIfAborted();
      if (run.status !== 'succeeded') throw new LabError(run.error || 'H3 render failed');
      i.frames = await extractFrames(dir, run);
      i.status = 'succeeded';
    } catch (error) {
      if (signal.aborted) {
        store.save({ ...i, status: 'skipped' });
        return;
      }
      i.status = 'failed';
      i.error = error instanceof LabError ? error.message : 'Batch render failed';
    }
    store.save(i);
  }
  async function queue(id: string, signal: AbortSignal, retryId?: string) {
    while (!signal.aborted) {
      const b = store.get(id);
      const next = b.items.find(i => i.included && i.status === 'prepared' && (!retryId || i.itemId === retryId));
      if (!next) {
        if (retryId && b.items.some(i => i.included && i.status === 'prepared')) {
          store.status(id, 'ready');
          return;
        }
        store.status(id, b.items.some(i => i.included && i.status === 'failed') ? 'failed' : 'completed');
        return;
      }
      if (b.status !== 'running') return;
      await render(b, next, signal);
    }
  }
  api.post('/:id/start', c => {
    const b = store.get(c.req.param('id'));
    if (b.status === 'paused' && jobs.running?.id === b.batchId) {
      store.status(b.batchId, 'running');
    } else {
      const ready = b.items.filter(i => i.included && i.status === 'prepared');
      if (jobs.running || jobs.preparing?.id === b.batchId || !ready.length || ready.some(i => !i.ref2vaPromptEn.trim()))
        throw new LabError('Queue busy or no prepared prompts', 409);
      launch(b.batchId, 'running', signal => queue(b.batchId, signal));
    }
    return c.json(store.get(b.batchId), 202);
  });
  api.post('/:id/pause', c => {
    const id = c.req.param('id');
    if (jobs.running?.id !== id || jobs.running.controller.signal.aborted) throw new LabError('Queue not running', 409);
    store.status(id, 'paused');
    return c.json(store.get(id));
  });
  api.post('/:id/items/:item/skip', c => {
    const b = store.get(c.req.param('id'));
    const i = find(b, c.req.param('item'));
    if (jobs.preparing?.id === b.batchId || !['prepared', 'pending'].includes(i.status)) throw new LabError('Cannot skip active item', 409);
    store.save({ ...i, status: 'skipped' });
    return c.json(store.get(i.batchId));
  });
  api.post('/:id/items/:item/retry', c => {
    const b = editable(c.req.param('id'));
    const i = find(b, c.req.param('item'));
    loras.requireActive(i.loraId);
    if (!canRetryItem(i)) throw new LabError('Cannot retry item', 409);
    const phase = i.ref2vaPromptEn.trim() ? 'running' : 'preparing';
    if (jobs[phase]) throw new LabError('Queue busy', 409);
    i.included = true;
    i.runId = null;
    i.error = null;
    if (phase === 'running') {
      store.save({ ...i, status: 'prepared' });
      launch(i.batchId, phase, signal => queue(i.batchId, signal, i.itemId));
    } else {
      launch(i.batchId, phase, signal => prepareBatch(dir, send, store, b, signal, i));
    }
    return c.json(store.get(i.batchId), 202);
  });
  return api;
}
