import type { DatabaseSync } from 'node:sqlite';
import type { Lora } from '../../shared/v2/lab.ts';
import { grade, classifyCatalogRole, classifyPipelineFit, type PipelineFit, type AuthorPrefs, type LegacySource, type Stats } from '../../shared/v2/lora-quality.ts';

export function gradeRows(db: DatabaseSync, items: Lora[], preferences: AuthorPrefs, sources?: Map<string, LegacySource>) {
  const raw = db.prepare("SELECT json_extract(record,'$.row.source') source FROM v2_legacy_loras WHERE id=?");
  const cache = db.prepare('SELECT stats, pipelineFitOverride FROM v2_lora_quality WHERE lora_id=?');
  const card = db.prepare("SELECT summary_en, summary_zh FROM v2_lora_cards WHERE status='ready' AND lora_id=?");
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
    const summary = card.get(item.id);
    const fit = classifyPipelineFit(item, source, stats, [summary?.summary_en, summary?.summary_zh].join('\n'));
    const override = cached?.pipelineFitOverride as PipelineFit | null;
    const quality = grade(item, stats, fit, preferences, source, override);
    return { ...item, quality, catalogRole: classifyCatalogRole(item, quality.pipelineFit) };
  });
}

export function refreshRoles(db: DatabaseSync, id?: string) {
  const rows = id ? db.prepare('SELECT record FROM v2_loras WHERE id=?').all(id)
    : db.prepare('SELECT record FROM v2_loras').all();
  const items = rows.map(row => JSON.parse(String(row.record)));
  const save = db.prepare('UPDATE v2_loras SET catalog_role=? WHERE id=? AND catalog_role<>?');
  for (const item of gradeRows(db, items, { trustedAuthors: [], blockedAuthors: [] })) {
    save.run(item.catalogRole, item.id, item.catalogRole);
  }
}
