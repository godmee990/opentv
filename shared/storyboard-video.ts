import type { CanvasDocument, CanvasNode, ScriptShot } from './types.ts';

export interface TreatmentSettings {
  h3ShotOnly?: boolean;
  storyboardMode?: 'whole' | 'per-shot';
  scriptTreatment?: 'auto' | 'normal' | 'sensitive';
  sensitiveWriter?: { model: string; providerId: string };
  scriptDecision?: 'general' | 'sensitive';
  videoDecision?: 'general' | 'sensitive';
  decisionKey?: string;
  scriptDurationSec?: number;
  videoTreatment?: 'auto' | 'normal' | 'sensitive';
}

export function storyboardVideo(shot: ScriptShot): Partial<CanvasNode['data']> {
  return {
    label: shot.title, mode: 'reference-to-video', model: 'local/minimax-h3-ref2va',
    providerId: 'local-minimax-h3', resolution: '480p', durationSec: shot.durationSec,
    generateAudio: false,
    prompt: [shot.visualPrompt, shot.camera, shot.motionPrompt, shot.dialogue].filter(Boolean).join('\n'),
  };
}

export function shotTiming(canvas: CanvasDocument | undefined, shot: ScriptShot) {
  const video = canvas?.nodes.find(n => n.id === shot.videoNodeId)?.data;
  const take = video?.takeHistory?.[video.activeTakeIndex ?? -1];
  const asset = take?.outputAssets?.[0];
  const raw = take?.outputMetadataSource === 'file' ? asset?.durationSec : undefined;
  const used = canvas?.nodes.flatMap(n => n.data.editorTimeline?.clips ?? [])
    .filter(c => c.sourceNodeId === shot.videoNodeId && c.assetPath === asset?.relativePath)
    .map(c => c.durationSec);
  return [shot.durationSec, take?.durationSec, raw, used?.length ? used.reduce((a, b) => a + b, 0) : undefined]
    .map(n => n == null ? '–' : Number(n.toFixed(3)) + 's').join(' / ');
}
