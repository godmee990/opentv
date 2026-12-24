import type { CanvasNode } from './types.ts';

export function refDuration(nodes: CanvasNode[], node: CanvasNode) {
  if (node.data.model !== 'local/minimax-h3-ref2va') return;
  const shots = nodes.flatMap(n => n.data.scriptShots ?? []).filter(s => s.videoNodeId === node.id);
  return shots.length === 1 ? shots[0].durationSec : node.data.durationSec;
}
