import { AsyncLocalStorage } from 'node:async_hooks';
import { h3Video } from '../../shared/h3-routing.ts';
import type { CanvasDocument } from '../../shared/types.ts';
import type { ProviderService } from '../providers/store.ts';

const edits = new AsyncLocalStorage<boolean>();
const tools = new Set(['add_node', 'create_canvas_node', 'batch_build_workflow', 'update_node', 'update_canvas_node',
  'connect_nodes', 'disconnect_nodes', 'import_asset']);

export async function withVideoEdits<T>(service: ProviderService, name: string, run: () => Promise<T>) {
  if (!tools.has(name) || !(await service.getUserSettings?.())?.preferRunPodH3) return run();
  return edits.run(true, run);
}

export function routeEditedVideos(before: CanvasDocument, next: CanvasDocument) {
  if (!edits.getStore()) return next;
  const prior = new Map(before.nodes.map(n => [n.id, n]));
  const inputs = (canvas: CanvasDocument, id: string) => JSON.stringify(canvas.edges.filter(e => e.target === id));
  for (const node of next.nodes) {
    if (node.type !== 'video') continue;
    const old = prior.get(node.id);
    if (!old || JSON.stringify(old.data) !== JSON.stringify(node.data) || inputs(before, node.id) !== inputs(next, node.id)) {
      Object.assign(node.data, h3Video(next, node).data);
    }
  }
  return next;
}
