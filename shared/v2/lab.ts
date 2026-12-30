import type { LoraQualityMetrics } from './lora-quality.ts';
import type { QualityPreset } from './quality.ts';
import type { LlmCallRecord, PublicSettings } from './types.ts';

export const roles = ['male', 'female', 'character', 'scene', 'prop', 'other'] as const;
export const ratings = ['normal', 'good', 'excellent', 'rejected'] as const;
export type Review = { rating: typeof ratings[number] | null; notes: string };
export type Parameters = {
  strength?: number; width?: number; height?: number; durationSec?: number; steps?: number; cfg?: number; samplePrompt?: string;
};
export type Example = Parameters & {
  id: string; mediaKind: 'image' | 'video'; url: string; thumbnailUrl?: string; localPath?: string;
  prompt?: string; negativePrompt?: string; seed?: number; notes?: string;
};
export type Transfer = {
  status: 'installed' | 'not_installed' | 'downloading' | 'failed'; percent: number;
  verifying?: boolean; bytesDownloaded: number; totalBytes: number; fileName: string; error?: string;
};
export const cardLists = ['cameraAnglesZh', 'cameraAnglesEn', 'actionVocabZh', 'actionVocabEn',
  'pacingBeatsZh', 'pacingBeatsEn', 'soundCuesEn', 'pitfallsZh', 'pitfallsEn'] as const;
export type CardFields = Record<typeof cardLists[number], string[]> & {
  summaryZh: string; summaryEn: string; recommendedStrength: number | null;
};
export type PerformanceCard = CardFields & {
  status: 'pending' | 'ready' | 'failed'; traceId: string | null; error: string | null;
  manualOverride: boolean; updatedAt: string;
};
export const catalogRoles = ['lora', 'system_turbo', 'incompatible'] as const;
export type LoraCatalogRole = typeof catalogRoles[number];
export type Lora = Review & {
  catalogRole: LoraCatalogRole;
  baseModel?: string;
  performanceCard?: PerformanceCard;
  boundToPose?: boolean;
  installedVolumeId?: string; installedFileName?: string; legacyId?: string; originalFileName?: string; legacyFileNames?: string[]; installStatus?: Transfer['status'];
  downloadUrl?: string; fileSizeBytes?: number; sha256?: string; usageGuide?: string; recommendedParams?: Parameters;
  examples?: Example[]; sourceUrl?: string; civitaiModelId?: string; civitaiVersionId?: string;
  quality?: LoraQualityMetrics;
  editedFields?: string[];
  id: string; fileName: string; displayName: string; triggerWords: string; defaultStrength: number;
  category: string; tags: string[]; sourceStatus: 'manual' | 'synced'; createdAt: string; updatedAt: string;
};
export function needsCard(item: Lora, scope = 'curated', force = false) {
  if (item.catalogRole !== 'lora') return false;
  if (!force && (item.performanceCard?.manualOverride || item.performanceCard?.status === 'ready')) return false;
  return item.installStatus === 'installed' || (scope === 'curated' &&
    (item.boundToPose || item.quality?.qualityTier === 'S' || item.quality?.qualityTier === 'A'));
}

export interface ReferenceAsset {
  referenceRole?: import('./canvas-adult.ts').CanvasAdultRefRole;
  id: string; slotRole: typeof roles[number]; notes?: string; mediaKind: 'image' | 'video'; label: string;
  fileName: string; mimeType: string; byteSize: number; storagePath: string;
  enabledByDefault: boolean; sortOrder: number; createdAt: string;
}

export function orderAssets(assets: ReferenceAsset[]) {
  return [...assets].sort((a, b) => roles.indexOf(a.slotRole) - roles.indexOf(b.slotRole)
    || a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function buildRef2vaManifest(assets: ReferenceAsset[]) {
  let pictures = 0, videos = 0;
  return orderAssets(assets).map(({ id, fileName, slotRole, referenceRole, label, mediaKind, mimeType, byteSize }) => ({
    id, slotRole, ...(referenceRole && { role: referenceRole }), label, kind: mediaKind, name: fileName, mimeType, byteSize,
    refTag: mediaKind === 'image' ? '<Picture ' + ++pictures + '>' : '<Video ' + ++videos + '>',
  }));
}

export interface Shot {
  loraId: string; assetIds: string[]; jobType: 'standard' | 'replacement';
  contentMode: 'normal' | 'sensitive'; userDraft: string;
}
export function expansionModel(router: Pick<PublicSettings['openrouter'], 'defaultModel' | 'sensitiveModel'>,
  mode: Shot['contentMode']) {
  const sensitive = mode === 'sensitive';
  return {
    modelUsed: (sensitive && router.sensitiveModel) || router.defaultModel,
    usedFallbackFromEmptySensitiveModel: sensitive && !router.sensitiveModel,
  };
}
export type Expansion = ReturnType<typeof expansionModel> & Pick<LlmCallRecord,
  'status' | 'traceId' | 'httpStatus' | 'upstreamError'> & {
  promptSlotId: string; activeSlotIds: string[]; expandedPrompt: string;
  assetManifest: ReturnType<typeof buildRef2vaManifest>;
};
export type Render = Shot & {
  h3Mode?: 'ref2va' | 'fl2va';
  qualityPreset: QualityPreset;
  steps?: number; cfg?: number;
  finalPrompt: string; loraStrength: number; seed: number; width: number; height: number; durationSec: number;
  llmTraceId: string | null; reusedPromptFromRunId: string | null;
};
export type Stage = 'submitting' | 'queued' | 'running' | 'downloading' | 'succeeded' | 'failed';
export type LoraRun = Render & Review & {
  stage?: Stage; stageLabel?: string; progressPercent?: number; currentStep?: number; totalSteps?: number;
  elapsedMs?: number; queuePosition?: number; estimated?: boolean;
  runId: string; loraFileName: string; assetManifestJson: string; h3PayloadSummaryJson: string;
  modelUsed: string | null; promptSlotId: string | null; h3JobId: string | null;
  status: 'queued' | 'running' | 'succeeded' | 'failed'; outputVideoPath: string | null;
  outputVideoUrl: string | null; error: string | null; latencyMs: number; createdAt: string; updatedAt: string;
};
