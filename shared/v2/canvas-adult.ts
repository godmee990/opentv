import { resolveRecommendedLoraStrength, type VisualStyle } from './visual-style.ts';
import type { CanvasDocument, CanvasNode } from '../types.ts';
import { defaultBible, type StoryBible, type ContinuityMode } from './director-studio.ts';
import { projectQuality, type QualityPreset } from './quality.ts';

export type ContentRating = 'normal' | 'adult';
export const referenceRoles = ['male', 'female', 'character', 'scene', 'prop', 'pose', 'prev_last_frame', 'other'] as const;
export type CanvasAdultRefRole = typeof referenceRoles[number];
export interface CanvasAdultReference {
  id: string;
  source: 'v2_asset' | 'pose_image' | 'project_asset' | 'upstream_image_node' | 'upstream_video_last_frame';
  refId: string;
  role: CanvasAdultRefRole;
  label: string;
  poseId?: string;
}

export interface AdultNodeFields {
  visualStyle?: VisualStyle;
  contentRating?: ContentRating;
  adultDirector?: AdultDirectorConfig;
  adultDirectorId?: string;
  adultVideo?: AdultVideoConfig;
}

export interface AdultShotFields {
  qualityPreset?: QualityPreset;
  visualStyle?: VisualStyle;
  loraId?: string | null;
  loraStrength?: number;
  includeTriggerWords?: boolean;
  customTriggerWords?: string | null;
  poseId?: string | null;
  poseImageId?: string | null;
  phase?: import('./director-studio.ts').ShotPhase;
  continuityMode?: ContinuityMode;
  transitionNote?: string;
  ref2vaPromptZh?: string;
  ref2vaPromptEn?: string;
  expandTraceId?: string | null;
  translateTraceId?: string | null;
}

export interface AdultDirectorConfig {
  visualStyle?: VisualStyle;
  storyBible: StoryBible;
  qualityPreset: QualityPreset;
  references: CanvasAdultReference[];
  planTraceId?: string | null;
}

export function defaultAdultDirectorConfig(aspectRatio?: string): AdultDirectorConfig {
  return { storyBible: { ...defaultBible }, qualityPreset: projectQuality(aspectRatio).qualityPreset, references: [] };
}

export interface AdultVideoConfig {
  visualStyle?: VisualStyle;
  loraId: string | null;
  loraName?: string;
  loraStrength: number;
  includeTriggerWords: boolean;
  customTriggerWords?: string | null;
  useLoraCard: boolean;
  continuityMode: ContinuityMode;
  continuityFrameOffsetSec?: number;
  qualityPreset: QualityPreset;
  durationSec: number;
  jobType: 'standard' | 'replacement';
  ref2vaPromptZh: string;
  ref2vaPromptEn: string;
  ref2vaZhDirty?: boolean;
  expandTraceId?: string | null;
  translateTraceId?: string | null;
  references: CanvasAdultReference[];
}

export function defaultAdultVideoConfig(style?: VisualStyle): AdultVideoConfig {
  return {
    loraId: null, loraStrength: resolveRecommendedLoraStrength(style), includeTriggerWords: true, useLoraCard: true,
    continuityMode: 'none', continuityFrameOffsetSec: 0.15, qualityPreset: 'fast',
    durationSec: 8, jobType: 'standard', ref2vaPromptZh: '', ref2vaPromptEn: '', references: [],
  };
}

export function upstreamVideoAsset(node?: CanvasNode) {
  const take = node?.data.takeHistory?.[node.data.activeTakeIndex ?? -1];
  return take?.outputAssets?.find(a => a.kind === 'video' && a.relativePath)
    ?? node?.data.outputAssets?.find(a => a.kind === 'video' && a.relativePath);
}

export function adultInputs(canvas: Pick<CanvasDocument, 'nodes' | 'edges'>, nodeId: string) {
  const nodes = new Map(canvas.nodes.map(n => [n.id, n]));
  const incoming = canvas.edges.filter(e => e.target === nodeId).map(e => nodes.get(e.source));
  return {
    images: incoming.filter((n): n is CanvasNode => n?.type === 'image'),
    video: incoming.find(n => n?.type === 'video'),
  };
}

type Input = Pick<CanvasNode, 'id' | 'data'> | CanvasAdultReference;
export function compileCanvasAdultManifest(images: readonly Input[], video: Input | null | undefined,
  manual: readonly CanvasAdultReference[], mode: ContinuityMode) {
  function upstream(n: Input, frame = false): CanvasAdultReference {
    return {
      id: n.id, refId: 'refId' in n ? n.refId : n.id,
      source: frame ? 'upstream_video_last_frame' : 'upstream_image_node',
      role: frame ? 'prev_last_frame' : 'role' in n ? n.role : 'character',
      label: 'data' in n ? n.data.label : n.label,
    };
  }
  const refs = images.map(n => upstream(n));
  for (const ref of manual) {
    if (ref.source === 'upstream_image_node') {
      const connected = refs.find(r => r.source === ref.source && r.refId === ref.refId);
      if (connected) connected.role = ref.role;
    } else {
      refs.push(ref.source === 'pose_image' ? { ...ref, role: 'pose' } : ref);
    }
  }
  if (video && mode !== 'none') refs.push(upstream(video, true));
  const unique = new Map<string, CanvasAdultReference>();
  for (const ref of refs) {
    const key = ref.source + ':' + ref.refId;
    if (!unique.has(key)) unique.set(key, ref);
  }
  if (unique.size > 9) throw new RangeError('H3 supports at most 9 reference images');
  return [...unique.values()].map((ref, i) => ({ ...ref, refTag: '<Picture ' + (i + 1) + '>' }));
}
