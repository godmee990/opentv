import { h3Opening } from './h3-opening.ts';
import { canonicalizeVideoMode } from './model-capabilities.ts';
import type { CanvasDocument, CanvasNode } from './types.ts';

export const h3Provider = 'local-minimax-h3';

interface VideoIntent {
  mode?: string;
  hasFirstFrame?: boolean;
  hasLastFrame?: boolean;
  hasReferenceImages?: boolean;
  hasVideoInput?: boolean;
}

export function h3Binding(intent: VideoIntent) {
  const mode = canonicalizeVideoMode(intent.mode);
  if (intent.mode?.trim() && (!mode || !['text-to-video', 'image-to-video', 'first-last-frame', 'reference-to-video'].includes(mode))) {
    throw Error('Unsupported RunPod H3 mode. Review video inputs or turn off the H3 preference.');
  }
  const reference = intent.hasReferenceImages || intent.hasVideoInput;
  const frames = intent.hasFirstFrame || intent.hasLastFrame;
  if (reference && frames) throw Error('Choose either H3 frame inputs or reference media.');
  if (reference || (!frames && mode === 'reference-to-video')) {
    return { providerId: h3Provider, model: 'local/minimax-h3-ref2va', mode: 'reference-to-video' } as const;
  }
  return { providerId: h3Provider, model: 'local/minimax-h3-fl2va',
    mode: intent.hasLastFrame || mode === 'first-last-frame' ? 'first-last-frame'
      : intent.hasFirstFrame || mode === 'image-to-video' ? 'image-to-video' : 'text-to-video' } as const;
}

export function h3Video(canvas: CanvasDocument, node: CanvasNode): CanvasNode {
  if (node.type !== 'video') return node;
  const data = node.data;
  if (data.h3ShotOnly === true && h3Opening(canvas, node)) {
    return { ...node, data: { ...data, ...h3Binding({ hasFirstFrame: true }) } };
  }
  const assets = data.inputAssets ?? [];
  const nodes = new Map(canvas.nodes.map(n => [n.id, n]));
  const incoming = canvas.edges.filter(edge => edge.target === node.id).map(edge => ({ edge, source: nodes.get(edge.source) }));
  const port = (key: string) => incoming.some(({ edge }) => edge.targetHandle === key);
  const first = port('first_frame') || assets.some(a => a.role === 'first_frame');
  const last = port('last_frame') || assets.some(a => a.role === 'end_frame');
  const refs = assets.some(a => a.role === 'reference' || a.role === 'character' || a.role === 'scene' || a.kind === 'video' || a.kind === 'audio') ||
    incoming.some(({ edge, source }) => edge.targetHandle?.startsWith('ref_') ||
      ['video', 'audio', 'editor'].includes(source?.type ?? '')) || !!data.referenceLinks?.length;
  const images = incoming.filter(({ source, edge }) => ['image', 'stage3d'].includes(source?.type ?? '') &&
    (!edge.targetHandle || edge.targetHandle === 'in')).length + assets.filter(a => a.kind === 'image' && !a.role).length;
  const inherited = canvas.nodes.some(n => n.data.scriptShots?.length &&
    (n.data.scriptShots.some(shot => shot.videoNodeId === node.id) || incoming.some(input => input.source === n)) &&
    (n.data.inputAssets?.length || n.data.referenceLinks?.length || canvas.edges.some(edge => edge.target === n.id &&
      ['image', 'stage3d', 'audio', 'video', 'editor'].includes(nodes.get(edge.source)?.type ?? ''))));
  const reference = refs || inherited || !!(canvas.consistencyLock?.locked && canvas.consistencyLock.characterIds?.length) ||
    (images > 0 && canonicalizeVideoMode(data.mode) === 'reference-to-video') || images > 2;
  const binding = h3Binding({ mode: data.mode, hasReferenceImages: reference,
    hasFirstFrame: first || (!reference && images > 0), hasLastFrame: last || (!reference && images > 1) });
  return { ...node, data: { ...data, ...binding } };
}

export function routeVideos(canvas: CanvasDocument, ids?: readonly string[]) {
  return { ...canvas, nodes: canvas.nodes.map(n => !ids || ids.includes(n.id) ? h3Video(canvas, n) : n) };
}
