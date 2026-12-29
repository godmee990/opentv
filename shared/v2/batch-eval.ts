import type { QualityPreset } from './quality.ts';
import type { Lora } from './lab.ts';

export type BatchMode = 'lora_only' | 'with_action';
export interface BatchInput {
  mode: BatchMode;
  loraIds: string[];
  poseId?: string;
  qualityPreset: QualityPreset;
  durationSec: number;
  seed: number;
  autoInstall: boolean;
}
export interface BatchItem {
  itemId: string;
  batchId: string;
  sortOrder: number;
  loraId: string;
  loraFileName: string;
  loraStrength: number;
  poseId: string | null;
  poseImageId: string | null;
  selectedAssetIds: string[];
  includeTriggerWords: boolean;
  included: boolean;
  draftZh: string;
  draftTraceId: string | null;
  ref2vaPromptEn: string;
  ref2vaPromptZh: string;
  expandTraceId: string | null;
  runId: string | null;
  frames: string[];
  status: 'pending' | 'preparing' | 'prepared' | 'installing' | 'rendering' | 'succeeded' | 'failed' | 'skipped';
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface Batch extends Omit<BatchInput, 'loraIds' | 'poseId'> {
  batchId: string;
  title: string;
  width: number;
  height: number;
  status: 'draft' | 'preparing' | 'ready' | 'running' | 'paused' | 'cancelling' | 'cancelled' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
  items: BatchItem[];
}

export function benchmarkCandidates(items: Lora[], preset: 'installed' | 'curated') {
  return items.filter(item => preset === 'installed' ? item.installStatus === 'installed' && !item.rating :
    item.quality && ['S', 'A'].includes(item.quality.qualityTier) && ['ref2va', 'both'].includes(item.quality.pipelineFit));
}
