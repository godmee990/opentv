import { outputSize, qualityKeys } from '../../shared/v2/quality.ts';
import { randomInt } from 'node:crypto';
import { shotReferences } from './director-references.ts';
export { shotReferences, applyContinuityTag } from './director-references.ts';
import { Hono } from 'hono';
import { z } from 'zod';
import { directorSequence } from './director-sequence.ts';
import { phases, type DirectorDetail, type DirectorShot } from '../../shared/v2/director-studio.ts';
import { buildRef2vaManifest, orderAssets, type Expansion, type Lora, type LoraRun, type ReferenceAsset, type Transfer,
  type Render, type Shot } from '../../shared/v2/lab.ts';
import { actionStore } from './action-store.ts';
import { cardContext, readCard } from './card-store.ts';
import { directorChat } from './director-chat.ts';
import { predominantlyChinese, translateScript } from './director-translate.ts';
import { directorStore } from './director-store.ts';
import { labStore, LabError, strength } from './lab-store.ts';

const id = z.string().min(1);
const sessionInput = z.object({
  title: z.string().trim().min(1), model: z.string().trim().nullable(),
  params: z.object({ temperature: z.number().min(0).max(2), maxTokens: z.int().positive(),
    topP: z.number().min(0).max(1) }).partial(),
}).partial();
const shotInput = z.object({
  title: z.string(), phase: z.enum(phases), transitionNote: z.string(),
  continuityMode: z.enum(['none','prev_last_frame']), continuityFrameOffsetSec: z.number().min(0.05).max(3),
  poseId: id.nullable(), poseImageId: id.nullable(), selectedAssetIds: z.array(id).max(12),
  loraId: id.nullable(), loraStrength: strength, includeTriggerWords: z.boolean(), useLoraCard: z.boolean(), shotScript: z.string(),
  customTriggerWords: z.string().nullable(), ref2vaPromptZh: z.string(),
  jobType: z.enum(['standard', 'replacement']), ref2vaPrompt: z.string(),
  seed: z.int().nonnegative().nullable(), qualityPreset: z.enum(qualityKeys), durationSec: z.int().min(1).max(15),
}).partial();
const chat = z.object({ message: z.string().trim().min(1), pinnedPoseId: id.optional(),
  pinnedImageId: id.optional(), shotId: id.optional() });

export interface Engine {
  advance(run: LoraRun, signal?: AbortSignal): Promise<LoraRun>;
  install(id: string): Transfer;
  expand(input: Shot & { includeTriggerWords: boolean }, files: ReferenceAsset[], lora?: Lora): Promise<Expansion>;
  submit(input: Render, files: ReferenceAsset[], lora?: Lora, signal?: AbortSignal): Promise<LoraRun>;
}

function ready(s: DirectorShot) {
  return s.ref2vaPrompt.trim() ? 'ref2va_ready' : s.shotScript.trim() ? 'script_ready' : 'draft';
}

export function directorRoutes(dir: string, send: typeof fetch, engine: Engine) {
  const api = new Hono();
  const store = directorStore(dir);
  const actions = actionStore(dir);
  actions.run(db => db.exec(`UPDATE v2_director_sessions SET sequence_status='failed', sequence_error='Sequence interrupted'
    WHERE sequence_status IN ('planning','expanding','rendering','stitching')`));
  const { assets, loras, runs, selected } = labStore(dir);
  const busy = new Set<string>();
  function poses() {
    return actions.list(true);
  }
  function current(s: DirectorShot) {
    const run = s.runId ? runs.list(' WHERE id=?', s.runId)[0] ?? null : null;
    if (s.runId && (!run || s.status === 'rendering' && ['failed', 'succeeded'].includes(run.status))) {
      s = store.save({ ...s, runId: run?.runId ?? null, status: run?.status === 'succeeded' ? 'done' : ready(s) });
    }
    return { shot: s, run };
  }
  function detail(id: string): DirectorDetail {
    const session = store.session(id);
    const shots = store.shots(id);
    const runsByShotId: Record<string, LoraRun> = {};
    shots.forEach((row, index) => {
      const { shot, run } = current(row);
      shots[index] = shot;
      if (run) runsByShotId[row.shotId] = run;
    });
    const shot = shots[0];
    const run = runsByShotId[shot.shotId] ?? null;
    for (const row of shots) if (row.loraId) row.performanceCard = readCard(dir, row.loraId);
    const pose = shot.poseId ? poses().find(p => p.poseId === shot.poseId) ?? null : null;
    const progress = session.sequenceStatus !== 'cancelled' ? sequence.jobs.get(id)?.progress : undefined;
    const sequenceProgress = progress ?? { phase: session.sequenceStatus, activeShotId: null,
      completedCount: shots.filter(s => s.status === 'done').length, totalCount: shots.length, startedAt: null };
    return { session, messages: store.messages(id), shots, pose, run, runsByShotId, sequenceProgress };
  }
  const sequence = directorSequence(dir, send, engine, store, busy, detail);
  api.route('/', sequence.api);
  api.get('/sessions', c => c.json(store.list()));
  api.post('/sessions', async c => {
    const data = sessionInput.parse(await c.req.json());
    const active = orderAssets(assets.list()).filter(a => a.enabledByDefault && a.mediaKind === 'image');
    const ids = ['male', 'female'].flatMap(role => active.filter(a => a.slotRole === role).slice(0, 1).map(a => a.id));
    return c.json(detail(store.create({ title: 'Session 1', model: null, params: {}, ...data }, ids)));
  });
  api.get('/sessions/:id', c => c.json(detail(c.req.param('id'))));
  api.put('/sessions/:id', async c => {
    const data = sessionInput.parse(await c.req.json());
    return c.json(store.update({ ...store.session(c.req.param('id')), ...data }));
  });
  api.delete('/sessions/:id', c => {
    const id = c.req.param('id');
    if (busy.has(id)) throw new LabError('Session busy', 409);
    store.remove(id);
    return c.json({ ok: true });
  });
  async function locked<T>(id: string, work: () => Promise<T>) {
    if (busy.has(id)) throw new LabError('Session busy', 409);
    busy.add(id);
    try {
      return await work();
    } finally {
      busy.delete(id);
    }
  }
  api.post('/sessions/:id/chat', async c => {
    const input = chat.parse(await c.req.json());
    const id = c.req.param('id');
    return locked(id, async () => {
      const { session, messages, shots } = detail(id);
      const s = shots.find(row => !input.shotId || row.shotId === input.shotId);
      if (!s) throw new LabError('Unknown shot', 404);
      const list = poses();
      const pin = list.find(p => p.poseId === input.pinnedPoseId);
      if ((input.pinnedPoseId && !pin) || (input.pinnedImageId && !pin?.images.some(i => i.imageId === input.pinnedImageId)))
        throw new LabError('Invalid pose or angle');
      const refs = buildRef2vaManifest(selected(s.selectedAssetIds)).map(a => a.refTag + ' ' + a.slotRole);
      if (input.pinnedImageId || s.poseImageId) refs.push('<Picture ' + (refs.filter(r => r.startsWith('<Picture')).length + 1) + '> pose');
      const reply = await directorChat(dir, send, session, messages, input.message, list, pin, input.pinnedImageId, refs,
        s.useLoraCard ? cardContext(s.performanceCard) : '');
      store.append(reply.userMessage, reply.assistantMessage, pin?.nameZh);
      return c.json(reply);
    });
  });
  function editable(id: string) {
    const { shot } = current(store.shot(id));
    if (busy.has(shot.sessionId) || shot.status === 'rendering') throw new LabError('Shot busy', 409);
    return shot;
  }
  api.put('/shots/:id', async c => {
    const patch = shotInput.parse(await c.req.json());
    const old = editable(c.req.param('id'));
    const s = { ...old, ...patch, ...outputSize(patch.qualityPreset ?? old.qualityPreset) };
    if (s.poseId !== old.poseId && patch.poseImageId === undefined) s.poseImageId = null;
    const selectedPose = s.poseId && (s.poseId !== old.poseId || s.poseImageId !== old.poseImageId)
      ? poses().find(p => p.poseId === s.poseId) : undefined;
    if (s.poseId && s.poseId !== old.poseId && !selectedPose) throw new LabError('Unknown pose');
    if (!s.ref2vaPrompt && !s.ref2vaPromptZh && (old.ref2vaPrompt || old.ref2vaPromptZh)) {
      s.expandTraceId = null;
      s.translateTraceId = null;
    }
    if (s.ref2vaPromptZh !== old.ref2vaPromptZh) s.ref2vaZhDirty = !!s.ref2vaPromptZh.trim();
    if (s.loraId !== old.loraId && !s.loraId) s.customTriggerWords = null;
    if (s.loraId) {
      const lora = loras.requireActive(s.loraId);
      if (old.loraId !== s.loraId && patch.customTriggerWords === undefined) s.customTriggerWords = lora.triggerWords;
      if (old.loraId !== s.loraId && patch.loraStrength === undefined) s.loraStrength = lora.defaultStrength ?? 0.8;
    }
    const multi = store.session(s.sessionId).mode === 'sequence';
    if (multi && s.durationSec < 5) throw new LabError('Minimum shot length is 5 seconds');
    if (multi && s.shotIndex === 1) s.continuityMode = 'none';
    if (s.continuityFrameOffsetSec !== old.continuityFrameOffsetSec) s.continuityStale = true;
    shotReferences(dir, s);
    s.error = null;
    s.status = ready(s);
    return c.json(store.save(s, multi ? undefined : selectedPose?.nameZh));
  });
  api.post('/shots/:id/translate-en', async c => {
    const body = await c.req.text();
    const { textZh } = z.object({ textZh: z.string().optional() }).parse(body ? JSON.parse(body) : {});
    const s = editable(c.req.param('id'));
    return locked(s.sessionId, async () => {
      const source = textZh ?? s.ref2vaPromptZh;
      if (!source.trim()) throw new LabError('Enter a Chinese script first');
      const result = await translateScript(dir, send, store.session(s.sessionId), source, 'English');
      const { traceId, status, upstreamError } = result;
      s.translateTraceId = traceId;
      s.ref2vaPromptZh = source;
      s.ref2vaZhDirty = status !== 'ok';
      if (status === 'ok') s.ref2vaPrompt = result.text;
      s.status = ready(s);
      return c.json({ shot: store.save(s), traceId, status, ref2vaPrompt: s.ref2vaPrompt, upstreamError });
    });
  });
  api.post('/shots/:id/:operation', async c => {
    const operation = z.enum(['expand', 'render']).parse(c.req.param('operation'));
    const output = operation === 'render' ? shotInput.pick({ qualityPreset: true, durationSec: true })
      .extend({ confirmed: z.literal(true) }).parse(await c.req.json()) : undefined;
    const s = editable(c.req.param('id'));
    if (output) {
      Object.assign(s, outputSize(output.qualityPreset ?? s.qualityPreset));
      s.durationSec = output.durationSec ?? s.durationSec;
      if (store.session(s.sessionId).mode === 'sequence') {
        if (s.durationSec < 5) throw new LabError('Minimum shot length is 5 seconds');
        if (output.qualityPreset || output.durationSec) store.save(s);
        return c.json(await sequence.renderOne(s));
      }
    }
    return locked(s.sessionId, async () => {
      const lora = s.loraId ? loras.requireActive(s.loraId) : undefined;
      const files = shotReferences(dir, s);
      const input: Shot = { contentMode: 'sensitive', jobType: s.jobType, userDraft: s.shotScript,
        loraId: s.loraId ?? '', assetIds: files.map(a => a.id) };
      if (operation === 'expand') {
        if (!s.shotScript.trim()) throw new LabError('Write a shot script first');
        const local = lora && { ...lora, triggerWords: (s.customTriggerWords ?? lora.triggerWords).trim() };
        if (s.useLoraCard && lora) input.userDraft += cardContext(readCard(dir, lora.id));
        const result = await engine.expand({ ...input, includeTriggerWords: s.includeTriggerWords }, files, local);
        s.expandTraceId = result.traceId;
        if (result.status !== 'ok') return c.json({ ...result, shot: store.save(s) });
        const chinese = predominantlyChinese(result.expandedPrompt);
        s.ref2vaPrompt = chinese ? '' : result.expandedPrompt;
        s.ref2vaPromptZh = chinese ? result.expandedPrompt : '';
        s.ref2vaZhDirty = chinese;
        s.translateTraceId = null;
        s.status = ready(s);
        const shot = store.save(s);
        if (chinese) return c.json({ ...result, shot });
        try {
          const translation = await translateScript(dir, send, store.session(s.sessionId), s.ref2vaPrompt, 'Simplified Chinese');
          s.translateTraceId = translation.traceId;
          if (translation.status === 'ok') s.ref2vaPromptZh = translation.text;
          return c.json({ ...result, shot: store.save(s), translationWarning: translation.upstreamError?.message });
        } catch (error) {
          return c.json({ ...result, shot, translationWarning: error instanceof Error ? error.message : 'Translation failed' });
        }
      }
      if (lora && lora.installStatus !== 'installed') throw new LabError('Install this LoRA on RunPod before rendering');
      if (!s.ref2vaPrompt.trim()) throw new LabError('Confirm a non-empty Ref2VA prompt');
      const run = await engine.submit({ ...input, finalPrompt: s.ref2vaPrompt, loraStrength: s.loraStrength,
        ...outputSize(s.qualityPreset), durationSec: s.durationSec, seed: s.seed ?? randomInt(2147483647),
        llmTraceId: actions.run(db => db.prepare("SELECT traceId FROM calls WHERE traceId=? AND json_extract(record,'$.status')='ok'")
          .get(s.expandTraceId)) ? s.expandTraceId : null, reusedPromptFromRunId: null }, files, lora);
      return c.json({ shot: store.save({ ...s, runId: run.runId, status: 'rendering' }), run });
    });
  });
  return api;
}
