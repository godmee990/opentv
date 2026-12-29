import type { QualityPreset } from './quality.ts';
import type { Lora, LoraRun } from './lab.ts';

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
  run?: Pick<LoraRun, 'stage' | 'progressPercent' | 'currentStep' | 'totalSteps' | 'createdAt'>;
  downloadPercent?: number;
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
  return items.filter(item => item.catalogRole === 'lora' && (preset === 'installed' ? item.installStatus === 'installed' && !item.rating :
    item.quality && ['S', 'A'].includes(item.quality.qualityTier) && ['ref2va', 'both'].includes(item.quality.pipelineFit)));
}

export function canRetryItem(item: BatchItem) {
  return item.status === 'failed' || item.status === 'skipped' ||
    (item.status === 'pending' && !!(item.draftTraceId || item.error));
}

export function itemProgress({ status, run, downloadPercent }: Pick<BatchItem, 'status' | 'run' | 'downloadPercent'>) {
  switch (status) {
    case 'pending':
    case 'skipped': return 0;
    case 'preparing': return 25;
    case 'prepared': return 50;
    case 'installing': return 55 + Math.round((downloadPercent ?? 0) / 10);
    case 'rendering': return 65 + Math.round((run?.progressPercent ?? 0) * 0.3);
    case 'failed':
    case 'succeeded': return 100;
  }
}

export function batchProgress(batch: Batch) {
  const included = batch.items.filter(i => i.included && i.status !== 'skipped');
  const rendering = ['running', 'paused', 'completed'].includes(batch.status) ||
    (['failed', 'cancelling', 'cancelled'].includes(batch.status) &&
      included.some(i => i.runId || ['installing', 'rendering', 'succeeded'].includes(i.status) ||
        (i.status === 'failed' && i.ref2vaPromptEn)));
  const prepared = included.filter(i => i.ref2vaPromptEn).length;
  const succeeded = included.filter(i => i.status === 'succeeded').length;
  const completed = rendering ? succeeded : prepared;
  let units = completed;
  for (const item of included) {
    if (rendering && (item.status === 'installing' || item.status === 'rendering')) units += (itemProgress(item) - 50) / 50;
    if (!rendering && item.status === 'preparing') units += 0.5;
  }
  const percent = included.length ? Math.min(completed === included.length ? 100 : 99, Math.round(units * 100 / included.length)) : 0;
  return { included, rendering, prepared, succeeded, completed, percent };
}
