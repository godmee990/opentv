import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { JobStatus, Stats } from '../../shared/v2/lora-quality.ts';

const count = z.number().nonnegative().nullish();
const counters = z.object({ downloadCount: count, thumbsUpCount: count, thumbsDownCount: count, commentCount: count });
const id = z.union([z.number(), z.string()]).transform(String);
const metadata = { baseModel: z.string().nullish(), baseModelType: z.string().nullish() };
const modelSchema = z.object({
  ...metadata, tags: z.array(z.string()).optional(),
  id, stats: counters.nullish(), creator: z.object({ username: z.string() }).nullish(),
  modelVersions: z.array(z.object({ ...metadata, id, stats: counters.nullish() })).optional(),
});
const response = z.object({ items: z.array(modelSchema) });

async function lookup(path: string, send: typeof fetch, apiKey: string) {
  for (let attempt = 0; ; attempt++) {
    const result = await send('https://civitai.com/api/v1/' + path, {
      signal: AbortSignal.timeout(15000), redirect: 'manual',
      headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
    }).catch(() => { throw new Error('Civitai request failed'); });
    const text = await result.text();
    if (result.headers.get('cf-mitigated') || /<html|<!doctype|challenge-platform|captcha/i.test(text.slice(0, 500))) {
      throw new Error('Civitai challenge or HTML response ' + result.status);
    }
    if (apiKey && result.status === 404) return null;
    if ((result.status >= 500 || (apiKey && result.status === 429)) && !attempt) {
      const retry = result.headers.get('retry-after');
      const wait = Number(retry) * 1000 || Date.parse(retry ?? '') - Date.now() || 0;
      if (wait > 30000) throw new Error('Civitai HTTP ' + result.status);
      await delay(Math.max(1500, wait));
      continue;
    }
    if (!result.ok) throw new Error('Civitai HTTP ' + result.status);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error('Invalid Civitai response');
    }
  }
}

export async function fetchStats(rows: Map<string, Stats>, send: typeof fetch, job: JobStatus,
  save: (key: string, stats: Stats) => void, apiKey: string) {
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
  function record(key: string, model?: z.infer<typeof modelSchema>) {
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
        baseModel: version?.baseModel ?? model?.baseModel, baseModelType: version?.baseModelType ?? model?.baseModelType,
        tags: model?.tags, statsFetchedAt: new Date().toISOString(), downloadCount, thumbsUpCount,
        thumbsDownCount: value('thumbsDownCount'), commentCount: value('commentCount') });
      job.succeeded++;
    }
    job.processed++;
  }

  const ids = [...groups.keys()];
  const size = apiKey ? 4 : 20;
  for (let i = 0; i < ids.length; i += size) {
    if (i) await delay(750);
    const slice = ids.slice(i, i + size);
    if (!apiKey) {
      const query = new URLSearchParams();
      for (const value of slice) query.append('ids', value);
      query.set('limit', String(slice.length));
      const { items } = response.parse(await lookup('models?' + query, send, apiKey));
      for (const modelId of slice) {
        const model = items.find(m => m.id === modelId);
        for (const key of groups.get(modelId)!) record(key, model);
      }
      continue;
    }
    const results = await Promise.allSettled(slice.map(async modelId => {
      const data = await lookup('models/' + modelId, send, apiKey);
      const model = modelSchema.nullable().parse(data);
      const versions = new Map<string, z.infer<typeof modelSchema> | null>();
      for (const key of groups.get(modelId)!) {
        const id = rows.get(key)!.civitaiVersionId;
        if (!model && id && /^\d+$/.test(id)) {
          if (!versions.has(id)) versions.set(id, modelSchema.nullable().parse(await lookup('model-versions/' + id, send, apiKey)));
          record(key, versions.get(id) ?? undefined);
        } else record(key, model ?? undefined);
      }
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
  job.status = 'completed';
}
