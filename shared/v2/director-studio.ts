import { tierRank } from './lora-quality.ts';
import type { QualityPreset } from './quality.ts';
import type { ActionPose } from './actions.ts';
import type { Lora, LoraRun, Transfer } from './lab.ts';

export const directorSlot = 'v2.director.rated_adult';
export interface DirectorSession {
  sessionId: string; title: string; model: string | null; promptSlotId: string;
  params: { temperature?: number; maxTokens?: number; topP?: number };
  createdAt: string; updatedAt: string;
}
export interface Recommendation {
  poseId: string; imageId?: string; reason: string; suggestedLoras: string[]; shotDraft?: string;
}
export interface DirectorMessage {
  messageId: string; sessionId: string; role: 'user' | 'assistant'; content: string;
  pinnedPoseId: string | null; pinnedImageId: string | null; recommendations: Recommendation[];
  traceId: string | null; createdAt: string;
}
export interface DirectorShot {
  shotId: string; sessionId: string; shotIndex: number; poseId: string | null; poseImageId: string | null;
  selectedAssetIds: string[]; loraId: string | null; loraStrength: number; includeTriggerWords: boolean;
  useLoraCard: boolean; performanceCard?: Lora['performanceCard'];
  customTriggerWords: string | null; ref2vaPromptZh: string; ref2vaZhDirty: boolean; translateTraceId: string | null;
  shotScript: string; jobType: 'standard' | 'replacement'; ref2vaPrompt: string; expandTraceId: string | null;
  seed: number | null; qualityPreset: QualityPreset; width: number; height: number; durationSec: number; runId: string | null;
  status: 'draft' | 'script_ready' | 'ref2va_ready' | 'rendering' | 'done';
  createdAt: string; updatedAt: string;
}
export interface DirectorDetail {
  session: DirectorSession; messages: DirectorMessage[]; shots: DirectorShot[];
  pose: ActionPose | null; run: LoraRun | null;
}

export function groupDirectorLoras(loras: Lora[], pose?: Pick<ActionPose, 'bindings'>, transfers: Record<string, Transfer> = {}) {
  const bound = new Set(pose?.bindings.map(b => b.loraId));
  const linked: Lora[] = [];
  const others: Lora[] = [];
  const installed = (a: Lora) => Number((transfers[a.id]?.status ?? a.installStatus) === 'installed');
  for (const item of loras) {
    if (item.catalogRole !== 'lora' || item.rating === 'rejected' || item.quality?.qualityScore === 0 || item.quality?.pipelineFit === 'incompatible') continue;
    (bound.has(item.id) ? linked : others).push(item);
  }
  for (const group of [linked, others]) group.sort((a, b) => installed(b) - installed(a)
    || tierRank(a.quality) - tierRank(b.quality) || (b.quality?.qualityScore ?? 0) - (a.quality?.qualityScore ?? 0));
  return { linked, others };
}
