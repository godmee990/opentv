import type { JobStatus } from '../../shared/v2/lora-quality.ts';
import { graded } from './quality-store.ts';
import { rerank } from './action-rerank.ts';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Hono } from 'hono';
import { z } from 'zod';
import { matchesAction, type ActionProgress } from '../../shared/v2/actions.ts';
import { actionStore } from './action-store.ts';
import { crawl } from './action-gallery.ts';
import { enrich, translation } from './action-vision.ts';
import { matchLoras } from './action-match.ts';
import { labStore, LabError, strength } from './lab-store.ts';

export function actionRoutes(dir: string, send: typeof fetch) {
  const api = new Hono();
  const { assets, loras } = labStore(dir);
  let store: ReturnType<typeof actionStore>;
  let job: JobStatus = { status: 'idle', processed: 0, total: 0, succeeded: 0, failed: 0 };
  let ranking = false;
  let progress: ActionProgress = { running: null, completed: 0, total: 0, stopped: false };
  api.onError((error, c) => {
    if (error instanceof LabError) return c.json({ error: error.message }, error.status);
    if (error instanceof SyntaxError || error instanceof z.ZodError) return c.json({ error: 'Invalid action input' }, 400);
    return c.json({ error: 'Cannot access action library' }, 500);
  });
  api.use('*', async (c, next) => {
    store ??= actionStore(dir);
    if ((ranking || progress.running) && c.req.method !== 'GET' && !c.req.path.endsWith('/stop')) {
      return c.json({ error: 'Action job running' }, 409);
    }
    await next();
  });
  api.get('/library-counts', c => c.json(store.run(db => db.prepare(
    "SELECT (SELECT count(*) FROM v2_loras WHERE catalog_role='lora') AS loras, (SELECT count(*) FROM v2_action_poses) AS actions"
  ).get())));
  api.get('/rerank-status', c => c.json(job));
  api.get('/gaps', c => c.json(store.list().filter(p => !p.bindings.length).map(p => ({
    ...p, suggestedSearchTerms: p.suggestedSearchTerms?.length ? p.suggestedSearchTerms : [p.englishTitle],
  }))));
  api.post('/rerank-loras', async c => {
    const body = await c.req.text();
    const { poseId } = z.object({ poseId: z.string().min(1).optional() }).parse(body ? JSON.parse(body) : {});
    if (ranking || progress.running) throw new LabError('Action job running', 409);
    const poses = store.list().filter(p => !poseId || p.poseId === poseId);
    if (!poses.length && poseId) throw new LabError('Unknown pose', 404);
    job = { status: 'running', processed: 0, total: poses.length, succeeded: 0, failed: 0 };
    ranking = true;
    void rerank(dir, store, send, job, poses).catch(error => {
      job.status = 'failed';
      job.error = String(error);
    }).finally(() => { ranking = false; });
    return c.json(job, 202);
  });
  api.get('/progress', c => c.json(progress));
  api.get('/poses', c => c.json(store.list()));
  api.post('/stop', c => {
    progress.stopped = true;
    return c.json(progress);
  });
  for (const action of ['crawl', 'enrich'] as const) {
    api.post('/' + action, async c => {
      const body = await c.req.text();
      const { poseId } = z.object({ poseId: z.string().min(1).optional() }).parse(body ? JSON.parse(body) : {});
      if (poseId && !store.list().some(p => p.poseId === poseId)) throw new LabError('Unknown pose', 404);
      if (progress.running) throw new LabError('Action job running', 409);
      progress = { running: action, completed: 0, total: 0, stopped: false };
      const work = action === 'crawl' ? crawl(dir, store, send, progress) : enrich(dir, store, send, progress, poseId);
      void work.catch(error => { progress.error = String(error); }).finally(() => { progress.running = null; });
      return c.json(progress, 202);
    });
  }
  api.put('/poses/:poseId', async c => {
    const patch = translation.partial().extend({
      professionalTerms: z.array(z.string()).optional(), stagingGuidanceZh: z.string().optional(),
      stagingGuidanceEn: z.string().optional(),
    }).parse(await c.req.json());
    const pose = store.list().find(p => p.poseId === c.req.param('poseId'));
    if (!pose) throw new LabError('Unknown pose', 404);
    store.save(pose.poseId, { ...pose, ...patch });
    return c.json({ ok: true });
  });
  api.post('/match-loras', c => c.json(matchLoras(store, graded(dir, loras.active()).filter(l => l.quality.qualityTier !== 'C' && l.quality.pipelineFit !== 'incompatible'))));
  api.post('/poses/:poseId/bindings', async c => {
    const data = z.object({ loraId: z.string(), recommendedStrength: strength.optional(),
      priority: z.int().default(1), notes: z.string().default('') }).parse(await c.req.json());
    const lora = loras.requireActive(data.loraId);
    const id = c.req.param('poseId');
    if (!store.list().some(p => p.poseId === id)) throw new LabError('Unknown pose', 404);
    store.run(db => db.prepare(`INSERT INTO v2_action_lora_bindings
      (pose_id,lora_id,match_source,match_score,matched_terms_json,recommended_strength,priority,notes)
      VALUES (?,?,'manual',100,'[]',?,?,?) ON CONFLICT(pose_id,lora_id) DO UPDATE SET
      match_source='manual',match_score=100,matched_terms_json='[]',recommended_strength=excluded.recommended_strength,
      fit_reason_zh=NULL,fit_reason_en=NULL,angle_note_zh=NULL,angle_note_en=NULL,rerank_trace_id=NULL,
      priority=excluded.priority,notes=excluded.notes,dismissed=0,updated_at=CURRENT_TIMESTAMP`)
      .run(id, lora.id, data.recommendedStrength ?? lora.defaultStrength, data.priority, data.notes));
    return c.json({ ok: true });
  });
  api.delete('/poses/:poseId/bindings/:loraId', c => {
    store.run(db => db.prepare(`UPDATE v2_action_lora_bindings SET dismissed=1,updated_at=CURRENT_TIMESTAMP
      WHERE pose_id=? AND lora_id=?`).run(c.req.param('poseId'), c.req.param('loraId')));
    return c.json({ ok: true });
  });
  function image(id: string) {
    const row = store.run(db => db.prepare(`SELECT * FROM v2_action_pose_images
      WHERE image_id=? AND download_status='downloaded'`).get(id));
    if (!row) throw new LabError('Image unavailable', 404);
    return row;
  }
  api.get('/images/:imageId/file', async c => {
    const row = image(c.req.param('imageId'));
    const thumb = c.req.query('thumb') === '1';
    const file = join(dir, String(thumb ? row.local_thumb_path : row.local_orig_path));
    return new Response(await readFile(file), { headers: { 'Content-Type': thumb ? 'image/jpeg' : 'image/png' } });
  });
  api.post('/images/:imageId/lab', async c => {
    const imageId = c.req.param('imageId');
    const row = image(imageId);
    const id = 'action-' + imageId;
    const storagePath = join('assets', id + '.png');
    await mkdir(join(dir, 'assets'), { recursive: true });
    await copyFile(join(dir, String(row.local_orig_path)), join(dir, storagePath));
    const prior = assets.list(' WHERE id=?', id).at(0);
    return c.json(assets.save(id, {
      id, storagePath, label: imageId, fileName: imageId + '.png', mimeType: 'image/png',
      byteSize: Number(row.byte_size), enabledByDefault: false, sortOrder: 0, createdAt: new Date().toISOString(),
      mediaKind: 'image', ...prior, slotRole: 'other',
    }));
  });
  api.get('/director-context', c => {
    if (c.req.query('rating') !== 'adult') throw new LabError('Adult rating required');
    const poses = store.list(true).filter(p => matchesAction(p, c.req.query('q') ?? '')).map(p => ({
      poseId: p.poseId, categoryZh: p.categoryZh, englishCategory: p.englishCategory, nameZh: p.nameZh,
      englishTitle: p.englishTitle, professionalTerms: p.professionalTerms, stagingGuidanceEn: p.stagingGuidanceEn,
      stagingGuidanceZh: p.stagingGuidanceZh, bindings: p.bindings,
      imageIds: p.images.filter(i => i.downloadStatus === 'downloaded').map(i => i.imageId),
    }));
    const categories = [...new Map(poses.map(p => [p.categoryZh, p.englishCategory]))]
      .map(([categoryZh, englishCategory]) => ({ categoryZh, englishCategory }));
    return c.json({ rating: 'adult', categories, poses });
  });
  return api;
}
