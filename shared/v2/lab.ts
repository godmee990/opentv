import type { LlmCallRecord, PublicSettings } from './types.ts';

export const roles = ['male', 'female', 'other'] as const;
export const ratings = ['normal', 'good', 'excellent'] as const;
export type Review = { rating: typeof ratings[number] | null; notes: string };
export type Lora = Review & {
  id: string; fileName: string; displayName: string; triggerWords: string; defaultStrength: number;
  category: string; tags: string[]; sourceStatus: 'manual' | 'synced'; createdAt: string; updatedAt: string;
};
export interface ReferenceAsset {
  id: string; slotRole: typeof roles[number]; mediaKind: 'image' | 'video'; label: string;
  fileName: string; mimeType: string; byteSize: number; storagePath: string;
  enabledByDefault: boolean; sortOrder: number; createdAt: string;
}

export function orderAssets(assets: ReferenceAsset[]) {
  return [...assets].sort((a, b) => roles.indexOf(a.slotRole) - roles.indexOf(b.slotRole)
    || a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function buildRef2vaManifest(assets: ReferenceAsset[]) {
  let pictures = 0, videos = 0;
  return orderAssets(assets).map(({ id, fileName, slotRole, label, mediaKind, mimeType, byteSize }) => ({
    id, slotRole, label, kind: mediaKind, name: fileName, mimeType, byteSize,
    refTag: mediaKind === 'image' ? '<Picture ' + ++pictures + '>' : '<Video ' + ++videos + '>',
  }));
}

export interface Shot {
  loraId: string; assetIds: string[]; jobType: 'standard' | 'replacement';
  contentMode: 'normal' | 'sensitive'; userDraft: string;
}
export function expansionModel(router: Pick<PublicSettings['openrouter'], 'defaultModel' | 'sensitiveModel'>,
  mode: Shot['contentMode'], override = '') {
  const sensitive = mode === 'sensitive';
  return {
    modelUsed: override.trim() || (sensitive && router.sensitiveModel) || router.defaultModel,
    usedFallbackFromEmptySensitiveModel: sensitive && !override.trim() && !router.sensitiveModel,
  };
}
export type Expansion = ReturnType<typeof expansionModel> & Pick<LlmCallRecord,
  'status' | 'traceId' | 'httpStatus' | 'upstreamError'> & {
  promptSlotId: string; activeSlotIds: string[]; expandedPrompt: string;
  assetManifest: ReturnType<typeof buildRef2vaManifest>;
};
export type Render = Shot & {
  finalPrompt: string; loraStrength: number; seed: number; width: number; height: number; durationSec: number;
  llmTraceId: string | null; reusedPromptFromRunId: string | null;
};
export type LoraRun = Render & Review & {
  runId: string; loraFileName: string; assetManifestJson: string; h3PayloadSummaryJson: string;
  modelUsed: string | null; promptSlotId: string | null; h3JobId: string | null;
  status: 'queued' | 'running' | 'succeeded' | 'failed'; outputVideoPath: string | null;
  outputVideoUrl: string | null; error: string | null; latencyMs: number; createdAt: string; updatedAt: string;
};
