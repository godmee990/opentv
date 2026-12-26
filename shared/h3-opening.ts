import type { AssetRef, CanvasDocument, CanvasEdge, CanvasNode } from './types.ts';

interface OpeningInput {
  edge: CanvasEdge;
  source: CanvasNode;
  asset: AssetRef;
  role: 'scene' | 'character';
}

export type H3Role = 'reference' | 'scene' | 'character' | 'motion';

export function h3Role(node: CanvasNode, asset: AssetRef, source?: CanvasNode): H3Role {
  const key = source ? 'node:' + source.id : 'asset:' + asset.id;
  const role = node.data.h3ReferenceRoles?.[key];
  if (role === 'character' || role === 'scene' || role === 'motion' || role === 'reference') return role;
  for (const role of [asset.role, asset.category]) {
    if (role === 'scene' || role === 'character') return role;
  }
  const label = source?.data.label?.trim() ?? '';
  if (/^(?:\u5206\u955c|shot|storyboard)\s*#?\d+/i.test(label)) return 'scene';
  if (/^(?:\u89d2\u8272\u53c2\u8003|character reference\b)/i.test(label)) return 'character';
  return 'reference';
}

type Graph = Pick<CanvasDocument, 'nodes' | 'edges' | 'consistencyLock'>;

export function h3Opening(canvas: Graph | undefined | null, node: CanvasNode) {
  const data = node.data;
  if (!canvas || node.type !== 'video' || data.providerId !== 'local-minimax-h3' ||
      (data.model !== 'local/minimax-h3-ref2va' && !(data.h3ShotOnly === true && data.model === 'local/minimax-h3-fl2va')) ||
      (!data.h3ShotOnly && canvas.edges.some(e => e.target === node.id && data.h3ReferenceRoles?.['node:' + e.source])) ||
      data.inputAssets?.length || data.referenceLinks?.length || canvas.consistencyLock?.locked ||
      canvas.nodes.some(n => n.data.scriptShots?.some(s => s.videoNodeId === node.id)) ||
      /(?:picture|image|ref(?:erence)?|\u56fe)\s*#?\d+/i.test(data.prompt ?? '')) return;
  const inputs: OpeningInput[] = [];
  const paths = new Set<string>();
  for (const edge of canvas.edges) {
    if (edge.target !== node.id) continue;
    const source = canvas.nodes.find(n => n.id === edge.source);
    if (edge.targetHandle !== 'ref_image' || source?.type !== 'image') return;
    const assets = source.data.outputAssets?.length ? source.data.outputAssets : source.data.inputAssets;
    if (assets?.length !== 1 || assets[0].kind !== 'image') return;
    const asset = assets[0];
    const role = h3Role(node, asset, source);
    if ((role !== 'scene' && role !== 'character') || !asset.relativePath || paths.has(asset.relativePath)) return;
    paths.add(asset.relativePath);
    inputs.push({ edge, source, asset, role });
  }
  const scenes = inputs.filter(i => i.role === 'scene');
  if (scenes.length !== 1 || inputs.length < 2) return;
  const scene = scenes[0];
  if (data.h3ShotOnly === true) {
    return { mode: 'image-to-video' as const,
      entries: [{ ...scene, edge: { ...scene.edge, targetHandle: 'first_frame' } }], prefix: '' };
  }
  const cast = inputs.filter(i => i.role === 'character');
  const labels = cast.map((_, i) => '<Picture ' + (i + 2) + '>').join(', ');
  const prefix = '<Picture 1> defines the opening scene and composition. ' + labels +
    ' guide character identity only. Follow the scene for age, clothing, props and setting.\n\n';
  return { mode: 'reference-to-video' as const, entries: [scene, ...cast], prefix };
}

declare module './types.ts' {
  interface CanvasNodeData {
    h3ReferenceRoles?: Record<string, H3Role>;
    h3ImageOrder?: string[];
  }
}

export function orderH3Images<T>(items: T[], order: readonly string[], key: (item: T) => string) {
  const ranks = new Map(order.map((id, index) => [id, index]));
  return items.sort((a, b) => (ranks.get(key(a)) ?? order.length) - (ranks.get(key(b)) ?? order.length));
}

export function referenceImagesInOrder<T extends { targetHandle?: string; orderIdx: number; ref: AssetRef }>(
  canvas: Graph, node: CanvasNode, images: T[], incoming: { source: CanvasNode }[], storyboard: boolean,
) {
  const order = node.data.h3ImageOrder;
  if (node.data.model !== 'local/minimax-h3-ref2va' || !Array.isArray(order) || storyboard || h3Opening(canvas, node)) {
    return images.filter(i => i.targetHandle === 'ref_image');
  }
  return orderH3Images([...images], order, i => {
    const source = incoming[i.orderIdx]?.source;
    return source ? 'node:' + source.id : 'asset:' + i.ref.id;
  });
}
