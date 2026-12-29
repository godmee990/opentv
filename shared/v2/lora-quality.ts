import type { Lora } from './lab.ts';

export type PipelineFit = 'ref2va' | 'h3_general' | 'fl2v_i2v' | 'incompatible';
export type QualityTier = 'S' | 'A' | 'B' | 'C';
export type AuthorPrefs = { trustedAuthors: string[]; blockedAuthors: string[] };
export type Stats = {
  author: string;
  civitaiModelId: string | null;
  civitaiVersionId: string | null;
  downloadCount: number | null;
  thumbsUpCount: number | null;
  thumbsDownCount: number | null;
  commentCount: number | null;
  statsStatus: 'ok' | 'unavailable' | 'pending';
  statsFetchedAt: string | null;
};
export type LoraQualityMetrics = Stats & {
  pipelineFit: PipelineFit;
  qualityScore: number;
  qualityTier: QualityTier;
  breakdown: {
    fitScore: number; completenessScore: number; communityScore: number; authorScore: number;
    manualOverride: 'excellent' | 'rejected' | null;
  };
};
export type JobStatus = {
  status: 'idle' | 'running' | 'completed' | 'stopped' | 'failed';
  processed: number; total: number; succeeded: number; failed: number; error?: string; traceId?: string;
};
export type LegacySource = { original?: string; compatible?: boolean; model?: string; version?: string };
export function pipelineFit(item: Lora, source?: LegacySource): PipelineFit {
  if (source?.compatible === false) return 'incompatible';
  const text = [item.fileName, item.displayName, ...item.tags, item.usageGuide, source?.original].join(' ');
  if (/(?:ref(?:erence)?|r)[ _-]*(?:2|to)[ _-]*v/i.test(text)) return 'ref2va';
  if (/fl[ _-]*2[ _-]*v|i2v|first[\W_]*(?:and[\W_]*)?last[\W_]*frame/i.test(text)) return 'fl2v_i2v';
  return 'h3_general';
}

export function grade(item: Lora, stats: Stats, fit: PipelineFit, prefs: AuthorPrefs, source?: LegacySource): LoraQualityMetrics {
  const fitScore = { ref2va: 35, h3_general: 22, fl2v_i2v: 8, incompatible: 0 }[fit];
  const prompt = item.recommendedParams?.samplePrompt?.trim();
  const examples = item.examples ?? [];
  const script = examples.some(e => e.prompt?.trim()) || (prompt && prompt !== item.triggerWords.trim())
    || /\[reference generation\]|example prompt[:*\s]+[^\s*]/i.test([item.usageGuide, source?.original].join('\n'));
  const completenessScore = (examples.some(e => e.mediaKind === 'video') ? 8 : 0)
    + (script ? 10 : 0) + (item.triggerWords.trim() ? 7 : 0);
  const up = stats.thumbsUpCount ?? 0;
  const ratio = (up + 1) / (up + (stats.thumbsDownCount ?? 0) + 2);
  const communityScore = stats.statsStatus === 'ok' ? Math.round(
    Math.min(15, 3 * Math.log10(1 + (stats.downloadCount ?? 0))) + Math.min(10, 4 * Math.log10(up + 1)) * ratio) : 10;
  const matches = (name: string) => !!stats.author && name.trim().toLowerCase() === stats.author.toLowerCase();
  const blocked = prefs.blockedAuthors.some(matches);
  const authorScore = blocked ? 0 : prefs.trustedAuthors.some(matches) ? 15 : 5;
  const manualOverride = item.rating === 'rejected' || item.rating === 'excellent' ? item.rating : null;
  const total = fitScore + completenessScore + communityScore + authorScore;
  const qualityScore = blocked || manualOverride === 'rejected' ? 0 : manualOverride === 'excellent' ? Math.max(95, total) : total;
  const qualityTier = qualityScore >= 78 ? 'S' : qualityScore >= 62 ? 'A' : qualityScore >= 45 ? 'B' : 'C';
  return { ...stats, pipelineFit: fit, qualityScore, qualityTier,
    breakdown: { fitScore, completenessScore, communityScore, authorScore, manualOverride } };
}

export function tierRank(q?: LoraQualityMetrics) {
  return q ? 'SABC'.indexOf(q.qualityTier) : 4;
}
