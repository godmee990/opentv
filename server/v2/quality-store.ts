import { Hono } from 'hono';
import { z } from 'zod';
import type { Lora } from '../../shared/v2/lab.ts';
import { grade, pipelineFit, type AuthorPrefs, type LegacySource, type Stats, type JobStatus } from '../../shared/v2/lora-quality.ts';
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
  return auditStore(dir).run(db => {
    const raw = db.prepare("SELECT json_extract(record,'$.row.source') source FROM v2_legacy_loras WHERE id=?");
    const cache = db.prepare('SELECT stats FROM v2_lora_quality WHERE lora_id=?');
    return items.map(item => {
      const legacyId = item.legacyId ?? '';
      const source: LegacySource = sources?.get(legacyId) ?? (legacyId ? JSON.parse(String(raw.get(legacyId)?.source ?? '{}')) : {});
      const cached = cache.get(item.id);
      const previous: Stats | undefined = cached && JSON.parse(String(cached.stats));
      const links = [item.sourceUrl, source.original].join('\n');
      const numeric = (...values: unknown[]) => values.map(String).find(value => /^\d+$/.test(value)) ?? null;
      const civitaiModelId = numeric(item.civitaiModelId, source.model, /civitai\.com\/models\/(\d+)/i.exec(links)?.[1]);
      const civitaiVersionId = numeric(item.civitaiVersionId, source.version, /[?&]modelVersionId=(\d+)/i.exec(links)?.[1]);
      const stats: Stats = previous && previous.civitaiModelId === civitaiModelId && previous.civitaiVersionId === civitaiVersionId
        ? previous : { civitaiModelId, civitaiVersionId, author: '', downloadCount: null, thumbsUpCount: null,
          thumbsDownCount: null, commentCount: null, statsStatus: civitaiModelId ? 'pending' : 'unavailable', statsFetchedAt: null };
      stats.author ||= /Author:\s*\[([^\]]+)\]/i.exec(source.original || item.usageGuide || '')?.[1].trim() ?? '';
      return { ...item, quality: grade(item, stats, pipelineFit(item, source), preferences, source) };
    });
  });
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
  api.get('/quality-status', c => c.json(job));
  api.post('/refresh-quality', async c => {
    const body = await c.req.text();
    const { fetchCivitai } = z.object({ fetchCivitai: z.boolean().optional() }).parse(body ? JSON.parse(body) : {});
    if (job.status === 'running') return c.json(job, 409);
    const sources = new Map(legacy(configDir).map(entry => [entry.id, entry.source]));
    const items = graded(dir, labStore(dir).loras.list(), sources);
    const rows = new Map<string, Stats>();
    for (const { id, quality } of items) {
      const { author, civitaiModelId, civitaiVersionId, downloadCount, thumbsUpCount, thumbsDownCount,
        commentCount, statsStatus, statsFetchedAt } = quality;
      rows.set(id, { author, civitaiModelId, civitaiVersionId, downloadCount, thumbsUpCount, thumbsDownCount,
        commentCount, statsStatus, statsFetchedAt });
    }
    run(db => {
      const insert = db.prepare('INSERT OR REPLACE INTO v2_lora_quality VALUES(?,?)');
      for (const [key, stats] of rows) insert.run(key, JSON.stringify(stats));
    });
    const save = (id: string, stats: Stats) => run(db => db.prepare(
      'INSERT OR REPLACE INTO v2_lora_quality VALUES(?,?)').run(id, JSON.stringify(stats)));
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
