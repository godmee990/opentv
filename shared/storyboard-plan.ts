import { loraPrompt, type LoraSlot } from './lora.ts';
import { effectiveNotes, sectionKeys, type SectionKey, type SectionNotes } from './h3-sections.ts';
import { refLimit } from './h3-limits.ts';
export { refLimit } from './h3-limits.ts';
import type { AssetRef, CanvasDocument, CanvasNode, ScriptShot } from './types.ts';

type Window = { shot: ScriptShot; start: number; end: number };
export type StorySegment = { start: number; durationSec: number; windows: Window[] };

export function incoming(canvas: Pick<CanvasDocument, 'nodes' | 'edges'>, id: string) {
  const ids = new Set(canvas.edges.filter(edge => edge.target === id).map(edge => edge.source));
  return canvas.nodes.filter(n => ids.has(n.id)).sort((a, b) => {
    const dy = (a.position?.y ?? 0) - (b.position?.y ?? 0);
    return Math.abs(dy) > 20 ? dy : (a.position?.x ?? 0) - (b.position?.x ?? 0);
  });
}

export const sensitiveFraming = 'Preserve the specified events, relationships, order, ending and exact dialogue. Directions take priority over reference material.';

export function referenceManifest<T>(images: T[], videos: T[], audio: T[], soundtracks: boolean[] = []) {
  let audioIndex = 0;
  return [
    ...images.map((input, i) => ({ kind: 'image' as const, input, label: '<Picture ' + (i + 1) + '>' })),
    ...videos.map((input, i) => ({
      kind: 'video' as const, input, label: '<Video ' + (i + 1) + '>',
      soundtrack: soundtracks[i] === false ? undefined : '<Audio ' + (++audioIndex) + '>',
    })),
    ...audio.map(input => ({ kind: 'audio' as const, input, label: '<Audio ' + (++audioIndex) + '>' })),
  ];
}

export function media(canvas: CanvasDocument, node: CanvasNode) {
  return incoming(canvas, node.id).flatMap(n => {
    if (!['image', 'video', 'audio', 'editor', 'stage3d'].includes(n.type)) return [];
    const outputs = n.data.outputAssets?.length ? n.data.outputAssets : n.data.inputAssets ?? [];
    const kind = n.type === 'editor' ? 'video' : n.type === 'stage3d' ? 'image' : n.type;
    return outputs.filter(a => a.kind === kind).map(a =>
      a.kind === 'video' && a.useSoundtrack == null && n.data.generateAudio === false
        ? { ...a, useSoundtrack: false } : a);
  });
}

export function storyboardPlan(canvas: CanvasDocument | null | undefined, node: CanvasNode) {
  if (!canvas || node.type !== 'video' || /lipsync|upscale|extend|video-to-video|first-last/.test(node.data.mode ?? '')) return;
  const parents = incoming(canvas, node.id);
  const bound = canvas.nodes.filter(n => n.data.scriptShots?.some(s => s.videoNodeId === node.id));
  const sources = bound.length ? bound : parents.filter(n => n.data.scriptShots?.length);
  if (!sources.length) return;
  const local = (!node.data.model && (!node.data.providerId || node.data.providerId === 'local-minimax-h3')) || /^local\/minimax-h3-(fl2va|ref2va)$/.test(node.data.model ?? '');
  if (bound.length && !local) return;
  const shots = sources.flatMap(n => n.data.scriptShots!.filter(s => !bound.length || s.videoNodeId === node.id));
  if (bound.length && (shots.length !== 1 || shots[0].durationSec == null)) return;
  const mode = bound.length ? 'bound' : node.data.storyboardMode ?? sources[0].data.storyboardMode ?? 'whole';
  const direct = media(canvas, node);
  const independent = bound.length && node.data.storyboardMode === 'independent';
  const attached = [...node.data.inputAssets ?? [], ...(independent ? [] : sources).flatMap(n => [...media(canvas, n), ...n.data.inputAssets ?? []])];
  const refs = new Map<string, AssetRef>();
  const inputs: AssetRef[] = [];
  for (const ref of [...direct, ...attached]) {
    const key = JSON.stringify([ref.sourceProjectId, ref.kind, ref.relativePath]);
    if (!ref.relativePath || refs.has(key) || !['image', 'audio', 'video'].includes(ref.kind)) continue;
    refs.set(key, ref);
    if (!direct.includes(ref)) {
      const inherited = local && !node.data.inputAssets?.includes(ref);
      inputs.push(inherited && (ref.kind === 'video' || ref.kind === 'audio')
        ? { ...ref, role: ref.kind === 'video' ? 'ref_video' : 'ref_audio' } : ref);
    }
  }
  const byKind = (kind: AssetRef['kind']) => [...refs.values()].filter(a => a.kind === kind);
  const videos = byKind('video');
  const soundtracks = videos.map(a => a.useSoundtrack !== false);
  const manifest = referenceManifest(byKind('image'), videos, byKind('audio'), soundtracks);
  const assets = manifest.map(r => r.input);
  const hasMedia = assets.length > 0;
  const model = local ? (hasMedia ? 'local/minimax-h3-ref2va' : 'local/minimax-h3-fl2va') : node.data.model;
  const { segments, durationSec } = storySegments(shots, local, mode, !!independent);
  const invalidSlot = canvas.edges.some(edge => {
    if (![node, ...sources].some(n => n.id === edge.target) || !edge.targetHandle?.startsWith('ref_')) return false;
    const kind = canvas.nodes.find(n => n.id === edge.source)?.type;
    return edge.targetHandle !== 'ref_' + (kind === 'editor' ? 'video' : kind === 'stage3d' ? 'image' : kind);
  });
  const issue = local && (refLimit(byKind('image').length, videos.length, byKind('audio').length)
    || invalidSlot && 'Check reference media roles.'
    || [node, ...sources].some(n => n.data.referenceLinks?.length) && 'Ref2VA requires local files for references.'
    || [...direct, ...attached].some(a => !a.relativePath || !['image', 'video', 'audio'].includes(a.kind)
      || (a.role === 'ref_video' || a.role === 'ref_audio') && a.role !== 'ref_' + a.kind) && 'Invalid Ref2VA reference or slot.');
  const error = issue ? issue
    : shots.some(s => !Number.isInteger(s.durationSec) || s.durationSec < 1 || (local && s.durationSec > 15))
    ? 'Edit the storyboard timing. Each H3 shot must be 1–15 whole seconds.'
    : local && (node.data.batchCount ?? 1) > 1 && segments.length > 1 ? 'Choose one take for a multi-part storyboard.' : undefined;
  const video: CanvasNode = { ...node, data: { ...node.data, durationSec: segments[0].durationSec,
    inputAssets: inputs, ...(local ? { model, providerId: 'local-minimax-h3',
      mode: hasMedia ? 'reference-to-video' : 'text-to-video' } : {}) } };
  return { sources, mode, manifest, soundtracks, assets, segments, durationSec, video, error, local };
}

export function storyboardNode(canvas: CanvasDocument | undefined, node: CanvasNode) {
  return storyboardPlan(canvas, node)?.video ?? node;
}

type StoryManifest = ReturnType<typeof referenceManifest<AssetRef>>;

export function storyboardDirections(segment: StorySegment, manifest: StoryManifest, silent: boolean, extra = '', notes: SectionNotes = {}) {
  const labels = manifest.flatMap(r => r.kind === 'video' && r.soundtrack ? [r.label, r.soundtrack] : [r.label]);
  const subjects = manifest.map(r => {
    if (r.kind === 'image') return r.label + ' Preserve visible subjects, appearance and clothing.';
    if (r.kind === 'video') return r.label + ' Use motion and timing only. Follow the saved actions and keep subjects fully clothed.'
      + (r.soundtrack ? ' ' + r.soundtrack + ' Reference soundtrack for timing only.' : '');
    return r.label + ' Use as a timing reference only.';
  });
  const details = segment.windows.map(({ shot, start, end }, i) => [
    'Shot ' + (i + 1) + ' [' + start + '–' + end + 's] ' + shot.title,
    shot.scene, shot.visualPrompt, shot.camera,
    shot.motionPrompt && 'Action (seconds from this cut): ' + shot.motionPrompt,
    shot.dialogue && (silent ? 'Silent dialogue cue: ' : 'Dialogue: ') + shot.dialogue,
  ].filter(Boolean).join('\n')).join('\n\n');
  const additions = effectiveNotes(notes, silent);
  const content: Record<SectionKey, string> = {
    subject_definitions: subjects.join('\n') || 'Use the subjects described in the shots.',
    summary: segment.durationSec + 's. ' + segment.windows.map(w => w.shot.title).join(' → '),
    retention_analysis: 'Maintain identity, wardrobe and spatial continuity through cuts. Follow the staged actions instead of freezing the reference pose.',
    detailed_description: (extra ? extra + '\n' : '') + details,
    overall_soundscape: silent ? 'Silent. No voices or effects.' : 'Use only specified dialogue and natural scene sounds.',
    non_diegetic_music: additions.non_diegetic_music ? '' : 'None.',
  };
  return sectionKeys.map(key => [key, content[key], additions[key]].filter(Boolean).join('\n')).join('\n\n').replace(/<(Picture|Video|Audio)\s+(\d+)>/gi, tag =>
    labels.find(label => label.toLowerCase() === tag.replace(/\s+/g, ' ').toLowerCase()) ?? '');
}

export function storySegments(shots: ScriptShot[], local = true, mode = 'whole', independent = false) {
  const segments: StorySegment[] = [];
  let durationSec = 0;
  for (const shot of shots) {
    let part = segments.at(-1);
    if (!part || (local && (mode === 'per-shot' || mode === 'independent' || part.durationSec + shot.durationSec > 15))) {
      part = { start: durationSec, durationSec: 0, windows: [] };
      segments.push(part);
    }
    const scene = independent && shot.storyEvent && !shot.scene?.includes(shot.storyEvent)
      ? shot.storyEvent + '\n' + shot.scene : shot.scene;
    part.windows.push({ shot: scene === shot.scene ? shot : { ...shot, scene }, start: part.durationSec, end: part.durationSec + shot.durationSec });
    part.durationSec += shot.durationSec;
    durationSec += shot.durationSec;
  }
  return { segments, durationSec };
}

export function storyboardPreview(plan: NonNullable<ReturnType<typeof storyboardPlan>>, sensitive: boolean, notes?: SectionNotes, stack: LoraSlot[] = []) {
  return plan.segments.map(part => loraPrompt(storyboardDirections(part, plan.manifest, !plan.video.data.generateAudio,
    plan.mode === 'bound' && plan.video.data.storyboardMode !== 'independent' ? '' : plan.video.data.prompt?.trim(), notes), stack) + (sensitive ? '\n' + sensitiveFraming : '')).join('\n\n');
}
