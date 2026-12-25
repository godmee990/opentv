import type { CanvasDocument, CanvasNode } from '../../shared/types.ts';

export function openingFixture() {
  const images: CanvasNode[] = ['Character reference | Mina', 'Character reference | Kai', 'Shot 7 | Summer'].map((label, i) => ({
    id: 'i' + i, type: 'image', position: { x: 0, y: i * 210 },
    data: { label, nodeType: 'image', status: 'completed', outputAssets: [
      { id: 'a' + i, kind: 'image', role: 'first_frame', relativePath: 'assets/images/' + i + '.png', name: i + '.png', createdAt: '' },
    ] },
  }));
  const video: CanvasNode = { id: 'v', type: 'video', position: { x: 400, y: 0 },
    data: { label: 'Video 7', nodeType: 'video', status: 'idle', prompt: 'Summer rain.',
      model: 'local/minimax-h3-ref2va', providerId: 'local-minimax-h3', mode: 'reference-to-video' } };
  const canvas: CanvasDocument = { id: 'c', name: 'test', projectId: 'p', createdAt: '', updatedAt: '',
    nodes: [...images, video], edges: images.map(({ id }) => ({ id, source: id, target: 'v', targetHandle: 'ref_image' })) };
  return { images, video, canvas };
}
