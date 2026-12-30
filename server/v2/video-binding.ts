import type { CanvasEdge, CanvasNode } from '../../shared/types.ts';

export const providerId = 'local-minimax-h3';
export const ref = 'local/minimax-h3-ref2va';
export const fl = 'local/minimax-h3-fl2va';

export function videoBinding(model?: string, mode?: string) {
  const frame = mode === 'image-to-video' || mode === 'first-last-frame' || mode === 'first_last_frame';
  return { providerId, model: model === fl || (model !== ref && frame) ? fl : ref };
}

export function canvasVideoBinding(node: CanvasNode, edges: CanvasEdge[]) {
  if (node.data.contentRating === 'adult') {
    return { providerId, model: node.data.adultVideo?.continuityMode === 'prev_last_frame_first' ? fl : ref };
  }
  const incoming = edges.filter(edge => edge.target === node.id);
  if (incoming.some(edge => edge.targetHandle === 'ref_image')) return { providerId, model: ref };
  if (incoming.some(edge => edge.targetHandle === 'first_frame')) return { providerId, model: fl };
  return videoBinding(node.data.model, node.data.mode);
}
