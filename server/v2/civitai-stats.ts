import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { JobStatus, Stats } from '../../shared/v2/lora-quality.ts';

const count = z.number().nonnegative().nullish();
const counters = z.object({ downloadCount: count, thumbsUpCount: count, thumbsDownCount: count, commentCount: count });
const id = z.union([z.number(), z.string()]).transform(String);
const response = z.object({ items: z.array(z.object({
  id, stats: counters.nullish(), creator: z.object({ username: z.string() }).nullish(),
  modelVersions: z.array(z.object({ id, stats: counters.nullish() })).optional(),
})) });

async function batch(ids: string[], send: typeof fetch) {
  const url = new URL('https://civitai.com/api/v1/models');
  for (const value of ids) url.searchParams.append('ids', value);
  url.searchParams.set('limit', String(ids.length));
  for (let attempt = 0; ; attempt++) {
    const result = await send(url.href, { signal: AbortSignal.timeout(15000), redirect: 'manual' });
    const text = await result.text();
    if (result.headers.get('cf-mitigated') || /<html|<!doctype|challenge-platform|captcha/i.test(text.slice(0, 500))) {
      throw new Error('Civitai challenge or HTML response ' + result.status);
    }
    if (result.status >= 500 && !attempt) {
      await delay(1500);
      continue;
    }
    if (!result.ok) throw new Error('Civitai HTTP ' + result.status);
    return response.parse(JSON.parse(text)).items;
  }
}

export async function fetchStats(rows: Map<string, Stats>, send: typeof fetch, job: JobStatus,
  save: (key: string, stats: Stats) => void) {
  const groups = new Map<string, string[]>();
  for (const [key, stats] of rows) {
    const model = stats.civitaiModelId;
    if (model && /^\d+$/.test(model)) groups.set(model, [...groups.get(model) ?? [], key]);
    else {
      save(key, { ...stats, statsStatus: 'unavailable' });
      job.processed++;
      job.failed++;
    }
  }
  const ids = [...groups.keys()];
  for (let i = 0; i < ids.length; i += 20) {
    if (i) await delay(750);
    const slice = ids.slice(i, i + 20);
    const models = await batch(slice, send);
    for (const modelId of slice) {
      const model = models.find(m => m.id === modelId);
      for (const key of groups.get(modelId)!) {
        const old = rows.get(key)!;
        const version = model?.modelVersions?.find(v => v.id === old.civitaiVersionId);
        const value = (name: keyof z.infer<typeof counters>) => version?.stats?.[name] ?? model?.stats?.[name] ?? null;
        const downloadCount = value('downloadCount');
        const thumbsUpCount = value('thumbsUpCount');
        if (downloadCount === null && thumbsUpCount === null) {
          if (old.statsStatus !== 'ok') save(key, { ...old, statsStatus: 'unavailable' });
          job.failed++;
        } else {
          save(key, { ...old, author: model?.creator?.username || old.author, statsStatus: 'ok',
            statsFetchedAt: new Date().toISOString(), downloadCount, thumbsUpCount,
            thumbsDownCount: value('thumbsDownCount'), commentCount: value('commentCount') });
          job.succeeded++;
        }
        job.processed++;
      }
    }
  }
  job.status = 'completed';
}
