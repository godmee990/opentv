import { tierRank } from './lora-quality.ts';
import type { QualityPreset } from './quality.ts';
import type { ActionPose } from './actions.ts';
import type { Lora, LoraRun, ReferenceAsset, Transfer } from './lab.ts';

export const directorSlot = 'v2.director.rated_adult';
export const phases = ['setup','warmup','buildup','main_act','climax','afterglow'] as const;
export type ShotPhase = typeof phases[number];
export type LoraPoolPolicy = 'curated_first' | 'installed_only' | 'all_active';

export const continuityModes = ['none', 'prev_last_frame', 'prev_last_frame_first'] as const;
export type ContinuityMode = typeof continuityModes[number];

export function usesPrevLastFrame(mode: ContinuityMode) {
  return mode === 'prev_last_frame' || mode === 'prev_last_frame_first';
}

export function buildFl2vaPrompt(ref2vaPromptEn: string, shotScript: string, triggers: string) {
  const clean = (s: string) => s
    .replace(/\[(?:reference generation[^\]]*|shot\s+\d+)\]|<(?:picture|subject)\s+\d+>|\b(?:fully_preserved|attribute_transfer|prev_last_frame)\b/gi, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^[,.:;–—\s-]+|\s+(?=[,.;!?])/g, '');
  const parts = ref2vaPromptEn.split(/\b(subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)\s*:/i);
  const sections = new Map<string, string>();
  for (let i = 1; i < parts.length; i += 2) sections.set(parts[i].toLowerCase(), clean(parts[i + 1]));
  const motion = sections.get('detailed_description') || sections.get('summary') || clean(shotScript) || clean(parts[0]);
  const prose = [motion, sections.get('overall_soundscape')].filter(Boolean).join('\n');
  const lower = prose.toLowerCase();
  const missing = clean(triggers).split(',').map(t => t.trim()).filter(t => t && !lower.includes(t.toLowerCase()));
  return [missing.join(', '), prose].filter(Boolean).join('\n');
}

export interface StoryBible {
  visualStyle?: import('./visual-style.ts').VisualStyle;
  premise: string; targetDurationSec: number; loraPoolPolicy: LoraPoolPolicy; sceneAssetId: string | null;
  castNotes: string; wardrobeProgression: string; sceneDescription: string;
  lightingStyle: string; cameraStyle: string; soundscapeTone: string;
}
export const defaultBible: StoryBible = {
  premise: '', targetDurationSec: 35, loraPoolPolicy: 'curated_first', sceneAssetId: null,
  castNotes: '', wardrobeProgression: '', sceneDescription: '', lightingStyle: '', cameraStyle: '', soundscapeTone: '',
};
export interface DirectorSession {
  mode: 'single' | 'sequence'; storyBible: StoryBible;
  sequenceStatus: 'idle' | 'planning' | 'expanding' | 'rendering' | 'stitching' | 'done' | 'failed' | 'cancelled';
  sequenceError: string | null; stitchedVideoPath: string | null; stitchedUpdatedAt: string | null;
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
  title: string; phase: ShotPhase; transitionNote: string; continuityMode: ContinuityMode;
  continuityFrameOffsetSec: number; continuityFramePath: string | null; continuityStale: boolean;
  polishTraceId: string | null; error: string | null;
  shotId: string; sessionId: string; shotIndex: number; poseId: string | null; poseImageId: string | null;
  selectedAssetIds: string[]; loraId: string | null; loraStrength: number; includeTriggerWords: boolean;
  useLoraCard: boolean; performanceCard?: Lora['performanceCard'];
  customTriggerWords: string | null; ref2vaPromptZh: string; ref2vaZhDirty: boolean; translateTraceId: string | null;
  shotScript: string; jobType: 'standard' | 'replacement'; ref2vaPrompt: string; expandTraceId: string | null;
  seed: number | null; qualityPreset: QualityPreset; width: number; height: number; durationSec: number; runId: string | null;
  status: 'draft' | 'script_ready' | 'ref2va_ready' | 'rendering' | 'done';
  createdAt: string; updatedAt: string;
}
export interface SequenceProgress {
  phase: DirectorSession['sequenceStatus']; activeShotId: string | null; completedCount: number;
  totalCount: number; startedAt: string | null;
}
export interface DirectorDetail {
  sequenceProgress: SequenceProgress; runsByShotId: Record<string, LoraRun>;
  session: DirectorSession; messages: DirectorMessage[]; shots: DirectorShot[];
  pose: ActionPose | null; run: LoraRun | null;
}

export function sequenceImages(items: ReferenceAsset[], scene: ReferenceAsset | undefined, reserved: number) {
  const images = items.filter(a => a.mediaKind === 'image');
  const actors = ['male', 'female'].flatMap(role => images.filter(a => a.slotRole === role).slice(0, 1));
  const ordered = [...new Map([...actors, ...(scene ? [scene] : []), ...images].map(a => [a.id, a])).values()];
  return ordered.slice(0, 9 - reserved).map((a, sortOrder) => ({
    ...a, sortOrder, slotRole: actors.some(actor => actor.id === a.id) ? a.slotRole : 'other' as const,
  }));
}

export function groupDirectorLoras(loras: Lora[], pose?: Pick<ActionPose, 'bindings'>, transfers: Record<string, Transfer> = {}) {
  const bound = new Set(pose?.bindings.map(b => b.loraId));
  const linked: Lora[] = [];
  const others: Lora[] = [];
  const rated = (a: Lora) => a.rating === 'excellent' ? 2 : a.rating === 'good' ? 1 : 0;
  const installed = (a: Lora) => Number((transfers[a.id]?.status ?? a.installStatus) === 'installed');
  for (const item of loras) {
    if (item.catalogRole !== 'lora' || item.rating === 'rejected' || item.quality?.qualityScore === 0 || item.quality?.pipelineFit === 'incompatible') continue;
    (bound.has(item.id) ? linked : others).push(item);
  }
  for (const group of [linked, others]) group.sort((a, b) => installed(b) - installed(a)
    || rated(b) - rated(a) || tierRank(a.quality) - tierRank(b.quality) || (b.quality?.qualityScore ?? 0) - (a.quality?.qualityScore ?? 0));
  return { linked, others };
}
