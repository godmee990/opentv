import { Hono } from 'hono';
import { z } from 'zod';
import type { Lora } from '../../shared/v2/lab.ts';
import { pipelineModes, type AuthorPrefs, type LegacySource, type Stats, type JobStatus } from '../../shared/v2/lora-quality.ts';
import { gradeRows, refreshRoles } from './catalog-role.ts';
import { auditStore } from './llm-audit-store.ts';
import { labStore } from './lab-store.ts';
import { settingsStore } from './settings.ts';
import { fetchStats } from './civitai-stats.ts';
import { legacy } from './catalog.ts';

function prefs(dir: string): AuthorPrefs {
  const row = auditStore(dir).run(db => db.prepare('SELECT prefs FROM v2_author_prefs WHERE id=1').get());
  return row ? JSON.parse(String(row.prefs)) : { trustedAuthors: [], blockedAuthors: [] };
}

export function graded(dir: string, items: Lora[], sources?: Map<string, LegacySource>) {
  const preferences = prefs(dir);
  return auditStore(dir).run(db => gradeRows(db, items, preferences, sources));
}

export function qualityRoutes(dir: string, configDir: string, send: typeof fetch) {
  const api = new Hono();
  const { run } = auditStore(dir);
  const names = z.array(z.string().trim().min(1));
  let job: JobStatus = { status: 'idle', processed: 0, total: 0, succeeded: 0, failed: 0 };
  api.get('/author-prefs', c => c.json(prefs(dir)));
  api.put('/author-prefs', async c => {
    const input = z.object({ trustedAuthors: names, blockedAuthors: names }).parse(await c.req.json());
    run(db => db.prepare('INSERT OR REPLACE INTO v2_author_prefs VALUES(1,?)').run(JSON.stringify(input)));
    return c.json(input);
  });
  api.put('/:id/pipeline-fit', async c => {
    const { pipelineFitOverride } = z.object({ pipelineFitOverride: z.enum([...pipelineModes, 'incompatible']).nullable() }).parse(await c.req.json());
    const item = labStore(dir).loras.get(c.req.param('id'));
    run(db => {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(`INSERT INTO v2_lora_quality(lora_id,stats,pipelineFitOverride) VALUES(?,'{}',?)
      ON CONFLICT(lora_id) DO UPDATE SET pipelineFitOverride=excluded.pipelineFitOverride`).run(item.id, pipelineFitOverride);
      refreshRoles(db, item.id);
      db.exec('COMMIT');
    });
    return c.json(graded(dir, [item])[0].quality);
  });
  api.get('/quality-status', c => c.json(job));
  api.post('/refresh-quality', async c => {
    const body = await c.req.text();
    const { fetchCivitai } = z.object({ fetchCivitai: z.boolean().optional() }).parse(body ? JSON.parse(body) : {});
    if (job.status === 'running') return c.json(job, 409);
    const entries = legacy(configDir);
    const sources = new Map(entries.map(entry => [entry.id, entry.source]));
    const items = graded(dir, labStore(dir).loras.list(), sources);
    const rows = new Map<string, Stats>();
    for (const { id, quality, catalogRole } of items) {
      if (catalogRole !== 'lora') continue;
      const { author, civitaiModelId, civitaiVersionId, downloadCount, thumbsUpCount, thumbsDownCount,
        commentCount, statsStatus, statsFetchedAt, baseModel, baseModelType, tags } = quality;
      rows.set(id, { author, civitaiModelId, civitaiVersionId, downloadCount, thumbsUpCount, thumbsDownCount,
        commentCount, statsStatus, statsFetchedAt, baseModel, baseModelType, tags });
    }
    const sql = `INSERT INTO v2_lora_quality(lora_id, stats) VALUES(?,?)
      ON CONFLICT(lora_id) DO UPDATE SET stats=excluded.stats`;
    run(db => {
      db.exec('BEGIN IMMEDIATE');
      const update = db.prepare(`UPDATE v2_legacy_loras SET record=json_set(record,'$.row.source',?)
        WHERE id=? AND json_extract(record,'$.row.source') IS NOT ?`);
      for (const entry of entries) update.run(entry.sourceJson, entry.id, entry.sourceJson);
      const insert = db.prepare(sql);
      for (const [key, stats] of rows) insert.run(key, JSON.stringify(stats));
      refreshRoles(db);
      db.exec('COMMIT');
    });
    const save = (id: string, stats: Stats) => run(db => {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(sql).run(id, JSON.stringify(stats));
      refreshRoles(db, id);
      db.exec('COMMIT');
    });
    job = { status: 'running', total: rows.size, processed: 0, succeeded: 0, failed: 0 };
    if (fetchCivitai) {
      void fetchStats(rows, send, job, save, settingsStore(dir).read().civitai.apiKey).catch(error => {
        job.status = 'stopped';
        job.error = String(error);
      });
    } else {
      job.processed = job.succeeded = rows.size;
      job.status = 'completed';
    }
    return c.json(job, 202);
  });
  return api;
}
