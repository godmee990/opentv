import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { z } from 'zod';
import { usesPrevLastFrame, type DirectorDetail, type DirectorSession, type DirectorShot, type SequenceProgress } from '../../shared/v2/director-studio.ts';
import type { LoraRun } from '../../shared/v2/lab.ts';
import { qualityKeys } from '../../shared/v2/quality.ts';
import { stitch } from './director-media.ts';
import { directorRender } from './director-render.ts';
import type { directorStore } from './director-store.ts';
import type { Engine } from './director-studio.ts';
import { bibleSchema, directorWriter, newShot } from './director-writer.ts';
import { LabError, labStore } from './lab-store.ts';

const offset = z.number().min(0.05).max(3);
const planInput = bibleSchema.partial().extend({ premise: z.string().trim().min(1),
  shotCountHint: z.int().min(2).max(36).optional(), qualityPreset: z.enum(qualityKeys).default('fast') });
const options = z.object({ shotIds: z.array(z.string()).min(1), force: z.boolean(),
  autoInstall: z.boolean(), skipDone: z.boolean(), qualityPreset: z.enum(qualityKeys) }).partial();
const root = '/sessions/:id';
const seq = root + '/sequence/';
const shots = root + '/shots';
const target = shots + '/:shotId';
const message = (error: unknown) => error instanceof LabError ? error.message : 'Director operation failed';

export function directorSequence(dir: string, send: typeof fetch, engine: Engine, store: ReturnType<typeof directorStore>,
  busy: Set<string>, detail: (id: string) => DirectorDetail) {
  const api = new Hono();
  const writer = directorWriter(dir, send);
  const { extract, render } = directorRender(dir, engine, store, send);
  const { assets } = labStore(dir);
  const jobs = new Map<string, { progress: SequenceProgress; controller: AbortController }>();
  function available(id: string) {
    if (busy.has(id)) throw new LabError('Session busy', 409);
    const d = detail(id);
    if (d.shots.some(s => s.status === 'rendering')) throw new LabError('Shot busy', 409);
    return d;
  }
  function find(id: string, shotId: string) {
    const d = available(id);
    const shot = d.shots.find(s => s.shotId === shotId);
    if (!shot) throw new LabError('Unknown shot', 404);
    return { ...d, shot };
  }
  function save(id: string, patch: Partial<DirectorSession>) {
    return store.update({ ...store.session(id), ...patch });
  }
  function validate(bible: DirectorSession['storyBible']) {
    if (bible.sceneAssetId && assets.get(bible.sceneAssetId).mediaKind !== 'image') throw new LabError('Choose an image');
    return bible;
  }
  async function work<T>(id: string, phase: SequenceProgress['phase'], fn: () => Promise<T>) {
    busy.add(id);
    try {
      save(id, { sequenceStatus: phase, sequenceError: null });
      const result = await fn();
      save(id, { sequenceStatus: jobs.get(id)?.controller.signal.aborted ? 'cancelled' : 'done' });
      return result;
    } catch (error) {
      const cancelled = jobs.get(id)?.controller.signal.aborted;
      save(id, { sequenceStatus: cancelled ? 'cancelled' : 'failed', sequenceError: cancelled ? null : message(error) });
      throw error;
    } finally {
      jobs.delete(id);
      busy.delete(id);
    }
  }
  api.put(root + '/story-bible', async c => {
    const data = z.object({ mode: z.enum(['single', 'sequence']).optional(), storyBible: bibleSchema.partial().optional() }).passthrough().parse(await c.req.json());
    const { session } = available(c.req.param('id')!);
    const mode = data.mode ?? session.mode;
    const storyBible = validate(bibleSchema.parse({ ...session.storyBible, ...(data.storyBible ?? data) }));
    save(session.sessionId, { mode, storyBible });
    return c.json(detail(session.sessionId));
  });
  api.post(seq + 'plan', async c => {
    const { qualityPreset, shotCountHint, ...input } = planInput.parse(await c.req.json());
    const id = c.req.param('id')!;
    const { session, shots } = available(id);
    const bible = validate({ ...session.storyBible, ...input });
    const traceId = await work(id, 'planning', async () => {
      const result = await writer.plan(shots[0], bible, qualityPreset, shotCountHint);
      store.replaceShots({ ...store.session(id), title: input.premise.slice(0, 64), mode: 'sequence',
        storyBible: result.storyBible }, result.shots);
      return result.traceId;
    });
    return c.json({ ...detail(id), traceId });
  });
  api.put(shots + '/quality', async c => {
    const { qualityPreset } = z.object({ qualityPreset: z.enum(qualityKeys) }).parse(await c.req.json());
    const id = c.req.param('id')!;
    store.setQuality(available(id).shots, qualityPreset);
    return c.json(detail(id));
  });
  api.post(shots, c => {
    const id = c.req.param('id')!;
    const { session, shots: rows } = available(id);
    store.replaceShots({ ...session, mode: 'sequence' }, [...rows, newShot(rows[0], rows.length + 1, rows[0].qualityPreset)]);
    return c.json(detail(id));
  });
  function reorder(d: DirectorDetail, ids: string[]) {
    if (!ids.length || new Set(ids).size !== ids.length) throw new LabError('Invalid storyboard order');
    const ordered = ids.map((id, i) => {
      const s = d.shots.find(row => row.shotId === id);
      if (!s) throw new LabError('Unknown shot');
      if (d.shots[s.shotIndex - 2]?.shotId !== ids[i - 1]) {
        s.continuityFramePath = null;
        if (!i) s.continuityMode = 'none';
        else if (s.shotIndex === 1) s.continuityMode = 'prev_last_frame';
        s.continuityStale = usesPrevLastFrame(s.continuityMode);
      }
      return s;
    });
    store.replaceShots(d.session, ordered);
    return detail(d.session.sessionId);
  }
  api.delete(target, c => {
    const d = find(c.req.param('id')!, c.req.param('shotId')!);
    return c.json(reorder(d, d.shots.filter(s => s !== d.shot).map(s => s.shotId)));
  });
  api.post(shots + '/reorder', async c => {
    const { shotIds } = z.object({ shotIds: z.array(z.string()) }).parse(await c.req.json());
    const d = available(c.req.param('id')!);
    if (shotIds.length !== d.shots.length) throw new LabError('Missing shot');
    return c.json(reorder(d, shotIds));
  });
  api.post(target + '/extract-last-frame', async c => {
    const { offsetFromEndSec } = z.object({ offsetFromEndSec: offset.optional() }).parse(JSON.parse(await c.req.text() || '{}'));
    const id = c.req.param('id')!;
    const { shot, shots } = find(id, c.req.param('shotId')!);
    const framePath = await work(id, 'idle', () => extract(shot, shots[shot.shotIndex], offsetFromEndSec));
    return c.json({ ...detail(id), framePath });
  });
  api.post(target + '/continuity-polish', async c => {
    const id = c.req.param('id')!;
    const { shot, shots, session } = find(id, c.req.param('shotId')!);
    const saved = await work(id, 'expanding', async () => store.save(await writer.expand(session.storyBible,
      shot, shots[shot.shotIndex - 2], true)));
    return c.json({ ...detail(id), traceId: saved.polishTraceId });
  });

  function start(id: string, phase: 'expanding' | 'rendering', input: z.infer<typeof options>,
    submitted?: (value: { shot: DirectorShot; run: LoraRun }) => void) {
    const d = available(id);
    if (d.session.mode !== 'sequence') throw new LabError('Switch to sequence mode first');
    const rows = d.shots.filter(s => !input.shotIds || input.shotIds.includes(s.shotId));
    if (!rows.length || input.shotIds && rows.length !== input.shotIds.length) throw new LabError('Invalid shot selection');
    if (phase === 'rendering' && input.qualityPreset) store.setQuality(rows, input.qualityPreset);
    const controller = new AbortController();
    const progress: SequenceProgress = { phase, activeShotId: null, completedCount: 0,
      totalCount: rows.length, startedAt: new Date().toISOString() };
    jobs.set(id, { controller, progress });
    return work(id, phase, async () => {
      for (const row of rows) {
        if (controller.signal.aborted) break;
        const s = store.shot(row.shotId);
        const previous = d.runsByShotId[s.shotId];
        progress.activeShotId = s.shotId;
        try {
          if (phase === 'expanding') {
            if (input.force || !s.ref2vaPrompt || !s.ref2vaPromptZh) {
              const result = await writer.expand(d.session.storyBible, s, d.shots[s.shotIndex - 2]);
              if (!controller.signal.aborted) store.save(result);
            }
          } else if (input.skipDone === false || s.status !== 'done' || s.continuityStale
            || previous?.status !== 'succeeded' || previous.width !== s.width || previous.height !== s.height
            || (previous.h3Mode === 'fl2va') !== (s.continuityMode === 'prev_last_frame_first')) {
            save(id, { stitchedVideoPath: null, stitchedUpdatedAt: null });
            await render(s, !!input.autoInstall, controller.signal, submitted);
          }
          progress.completedCount++;
        } catch (error) {
          if (controller.signal.aborted && !submitted) return;
          const failed = store.shot(s.shotId);
          if (!controller.signal.aborted || failed.status === 'rendering') store.save({ ...failed, error: message(error),
            status: failed.status === 'rendering' ? 'ref2va_ready' : failed.status });
          throw error;
        }
      }
    });
  }
  for (const op of ['render', 'expand']) api.post(seq + op, async c => {
    const input = options.parse(JSON.parse(await c.req.text() || '{}'));
    const id = c.req.param('id')!;
    const task = start(id, op === 'render' ? 'rendering' : 'expanding', input);
    void task.catch(error => {
      if (!(error instanceof LabError)) console.warn('Director queue failed', id, error instanceof Error ? error.name : 'Unknown error');
    });
    return c.json(detail(id), 202);
  });
  api.post(seq + 'cancel', c => {
    const id = c.req.param('id')!;
    const job = jobs.get(id);
    job?.controller.abort();
    const session = store.session(id);
    if (job?.progress.phase === 'rendering' || !job && !busy.has(id) && session.mode === 'sequence'
      && (session.sequenceStatus === 'rendering' || session.sequenceError === 'Sequence interrupted')) {
      for (const shot of store.shots(id)) {
        if (shot.status === 'rendering') store.save({ ...shot, status: 'ref2va_ready', error: null });
      }
      save(id, { sequenceStatus: 'cancelled', sequenceError: null });
    }
    return c.json(detail(id));
  });
  api.post(seq + 'stitch', async c => {
    const { audioCrossfadeSec } = z.object({ audioCrossfadeSec: z.number().min(0).max(1).default(0.15) })
      .parse(JSON.parse(await c.req.text() || '{}'));
    const id = c.req.param('id')!;
    const d = available(id);
    await work(id, 'stitching', async () => {
      const clips = d.shots.map(s => d.runsByShotId[s.shotId])
        .filter(run => run?.status === 'succeeded' && run.outputVideoPath);
      const stitchedVideoPath = await stitch(dir, id, clips, audioCrossfadeSec);
      save(id, { stitchedVideoPath, stitchedUpdatedAt: new Date().toISOString() });
    });
    return c.json(detail(id));
  });
  api.get(root + '/video', (c, next) => {
    const { stitchedVideoPath: path, sessionId } = store.session(c.req.param('id')!);
    if (!path || path !== 'director-renders/' + sessionId + '-final.mp4') throw new LabError('No final video', 404);
    c.header('X-Content-Type-Options', 'nosniff');
    return serveStatic({ root: dir, path })(c, next);
  });
  api.get('/continuity-frames/:file', (c, next) => {
    const file = c.req.param('file');
    if (!/^[a-f0-9-]{36}-last-[a-f0-9-]{36}\.jpg$/.test(file)
      || !lstatSync(join(dir, 'continuity', file), { throwIfNoEntry: false })?.isFile()) throw new LabError('Unknown frame', 404);
    c.header('X-Content-Type-Options', 'nosniff');
    return serveStatic({ root: dir, path: 'continuity/' + file })(c, next);
  });
  function renderOne(s: DirectorShot) {
    return new Promise<{ shot: DirectorShot; run: LoraRun }>((resolve, reject) => {
      start(s.sessionId, 'rendering', { shotIds: [s.shotId], skipDone: false }, resolve).catch(reject);
    });
  }
  api.post(target + '/render', async c => {
    z.object({ confirmed: z.literal(true) }).parse(await c.req.json());
    const { shot } = find(c.req.param('id')!, c.req.param('shotId')!);
    return c.json(await renderOne(shot));
  });
  return { api, jobs, renderOne };
}
