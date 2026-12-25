import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getOrderedIncomingEntries } from '../shared/media-refs.ts';
import type { CanvasDocument, CanvasNode } from '../shared/types.ts';

function fixture() {
  const images: CanvasNode[] = ['Character reference | Mina', 'Character reference | Kai', 'Shot 7 | Summer'].map((label, i) => ({
    id: 'i' + i, type: 'image', position: { x: 0, y: i * 100 },
    data: { label, nodeType: 'image', status: 'completed', outputAssets: [
      { id: 'a' + i, kind: 'image', role: 'first_frame', relativePath: i + '.jpg', name: label, createdAt: '' },
    ] },
  }));
  const video: CanvasNode = { id: 'v', type: 'video', position: { x: 400, y: 0 },
    data: { label: 'Video 7', nodeType: 'video', status: 'idle', prompt: 'Summer rain.',
      model: 'local/minimax-h3-ref2va', providerId: 'local-minimax-h3', mode: 'reference-to-video' } };
  const canvas: CanvasDocument = { id: 'c', name: 'test', projectId: 'p', createdAt: '', updatedAt: '',
    nodes: [...images, video], edges: images.map(({ id }) => ({ id, source: id, target: 'v', targetHandle: 'ref_image' })) };
  return { images, video, canvas };
}

test('H3 uses the shot before cast regardless of canvas layout', () => {
  const { images, canvas } = fixture();
  const order = () => getOrderedIncomingEntries(canvas, 'v').map(({ source }) => source.id);
  assert.deepEqual(order(), ['i2', 'i0', 'i1']);
  images[1].position.y = -100;
  assert.deepEqual(order(), ['i2', 'i0', 'i1']);
});
