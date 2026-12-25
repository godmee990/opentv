import { getOrderedIncomingEntries } from '../../shared/media-refs.ts';
import { incoming } from '../../shared/storyboard-plan.ts';
import type { CanvasDocument } from '../../shared/types.ts';

type Graph = Pick<CanvasDocument, 'nodes' | 'edges'>;
const known = new Map<string, string>();

export function layoutNodes(canvas: Graph) {
  const counts = new Map<string, number>();
  for (const edge of canvas.edges) counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1);
  return canvas.nodes.map(node => ({
    ...node,
    position: { x: 0, y: 0 },
    ...((counts.get(node.id) ?? 0) > 1 && {
      inputOrder: getOrderedIncomingEntries(canvas, node.id).map(({ edge }) => edge.id),
      storyOrder: incoming(canvas, node.id).map(source => source.id),
    }),
  }));
}

export function rememberLayout(revision: string, digest: () => string) {
  if (!known.has(revision)) known.set(revision, digest());
  if (known.size > 256) known.delete(known.keys().next().value!);
  return revision;
}

export function sameLayoutContent(a: string, b: string) {
  return known.has(a) && known.get(a) === known.get(b);
}
