import { protectedWeight, weightNames } from './lora-delete.ts';
import type { Lora, LoraCatalogRole } from './lab.ts';

export const pipelineModes = ['ref2va', 'fl2v_i2v', 'both', 'h3_general'] as const;
export type PipelineMode = typeof pipelineModes[number];
export type PipelineFit = PipelineMode | 'incompatible';
export type QualityTier = 'S' | 'A' | 'B' | 'C';
export type AuthorPrefs = { trustedAuthors: string[]; blockedAuthors: string[] };
export type Stats = {
  baseModel?: string | null;
  baseModelType?: string | null;
  tags?: string[];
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
  pipelineFitOverride: PipelineFit | null;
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
export function fitsRef2VA(fit?: PipelineFit) {
  return fit === 'ref2va' || fit === 'both';
}

function mode(text: string) {
  const ref = /(?:^|[^a-z0-9])(?:ref(?:erence)?|r)[ _-]*(?:2|to)[ _-]*v(?:ideo|a)?(?![a-z])/i.test(text);
  const frame = /(?:^|[^a-z0-9])(?:fl[ _-]*2[ _-]*va?|i2va?|first[\W_]*(?:and[\W_]*)?last)(?![a-z])/i.test(text);
  if (ref && frame) return 'both';
  if (ref) return 'ref2va';
  if (frame) return 'fl2v_i2v';
}

export function classifyCatalogRole(item: Lora, fit: PipelineFit): LoraCatalogRole {
  if (protectedWeight(item)) return 'system_turbo';
  return fit === 'incompatible' ? 'incompatible' : 'lora';
}

export function classifyPipelineFit(item: Lora, source?: LegacySource, stats?: Stats, summary = ''): PipelineFit {
  const names = weightNames(item).join('\n');
  if (source?.compatible === false || /^NF-22-/im.test(names)) return 'incompatible';
  const base = stats?.baseModel ?? item.baseModel;
  const model = [item.fileName, item.originalFileName, item.displayName, base].join('\n');
  const other = /(?:^|[^a-z])wan[ ._-]*2(?!\d)/i.test(model) || /^(?:sdxl|sd [123]|flux|krea|hunyuan|ltx)/i.test(base ?? '');
  if (other && !/h[ _-]*3|minimax/i.test(model)) return 'incompatible';
  const identity = [item.fileName, item.displayName, ...item.tags, stats?.baseModel, stats?.baseModelType,
    ...stats?.tags ?? []].join('\n');
  const lines = [item.usageGuide, source?.original].join('\n').replaceAll('\\_', '_')
    .replace(/https?:\/\/\S+/gi, '').split(/[\r\n]+|[.!?]\s+|[\u3002\uff0c]/)
    .map(line => line.split(/\[reference generation\]|example prompt/i, 1)[0])
    .filter(line => !/prompts?|templates?/i.test(line))
    .filter(line => !/\b(?:not|never|untested|unsupported|doesn't)\b|\u6ca1\u6709|\u672a\u6d4b|\u4e0d\u652f\u6301/i.test(line));
  const training = lines.filter(line => /training mode|trained (?:for|on|with)|created with|supports?\b/i.test(line));
  const card = item.performanceCard;
  return mode(training.join('\n')) ?? mode(identity)
    ?? mode(lines.filter(line => /base model|lora/i.test(line)).join('\n'))
    ?? mode([summary, card?.summaryEn, card?.summaryZh].join('\n'))
    ?? mode(lines.join('\n')) ?? 'h3_general';
}

export function grade(item: Lora, stats: Stats, fit: PipelineFit, prefs: AuthorPrefs, source?: LegacySource,
  pipelineFitOverride: PipelineFit | null = null): LoraQualityMetrics {
  if (pipelineFitOverride) fit = pipelineFitOverride;
  const fitScore = { ref2va: 35, both: 35, h3_general: 22, fl2v_i2v: 8, incompatible: 0 }[fit];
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
  return { ...stats, pipelineFitOverride, pipelineFit: fit, qualityScore, qualityTier,
    breakdown: { fitScore, completenessScore, communityScore, authorScore, manualOverride } };
}

export function tierRank(q?: LoraQualityMetrics) {
  return q ? 'SABC'.indexOf(q.qualityTier) : 4;
}
