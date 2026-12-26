import { getNodeOutputPorts, reconcileEdgesForNodeMode } from '@shared/canvas-ports';
import { orderH3Images } from '@shared/h3-opening';
import { h3Video } from '@shared/h3-routing';
import { refLimit } from '@shared/h3-limits';
import type { CanvasDocument, CanvasEdge, CanvasNode, CanvasNodeData } from '@shared/types';
import { h3InputError } from '../i18n/h3-input';

export function editH3(canvas: CanvasDocument, node: CanvasNode, patch: Partial<CanvasNodeData>,
  warn: (message: string, kind: 'warning') => void, locale: string,
  connection?: { edge: CanvasEdge; handle?: string | null }) {
  const data = { ...node.data, ...patch };
  const target = { ...node, data };
  const reject = () => { warn(h3InputError(locale), 'warning'); };
  let edges = canvas.edges;
  if (!data.h3ShotOnly && data.storyboardMode !== 'independent') {
    const slot = connection?.handle;
    if ((slot === 'first_frame' || slot === 'last_frame') && data.inputAssets) {
      const role = slot === 'first_frame' ? 'first_frame' : 'end_frame';
      data.inputAssets = data.inputAssets.filter(a => a.role !== role);
    }
    const nodes = new Map(canvas.nodes.map(n => [n.id, n]));
    const links = edges.filter(e => e.target === node.id).map(edge => {
      const source = nodes.get(edge.source);
      return { key: 'node:' + edge.source, role: edge === connection?.edge ? slot : edge.targetHandle,
        kind: source && getNodeOutputPorts(source.type)[0]?.channel };
    });
    const assets = (data.inputAssets ?? []).map(a => ({ key: 'asset:' + a.id, kind: a.kind, role: a.role }));
    const inputs = [...links, ...assets];
    const images = inputs.filter(i => i.kind === 'image');
    const videos = inputs.filter(i => i.kind === 'video').length;
    const audio = inputs.filter(i => i.kind === 'audio').length;
    if (data.referenceLinks?.length || refLimit(images.length, videos, audio)) return reject();

    const pair = data.mode === 'first-last-frame';
    const reference = data.mode === 'reference-to-video' || (!patch.mode && !pair &&
      (images.length > 1 || videos || audio || images.some(i => i.role === 'ref_image' || i.role === 'reference')));
    const rank = (role?: string | null) => role === 'first_frame' ? -1 : role === 'last_frame' || role === 'end_frame' ? 1 : 0;
    const added = connection && 'node:' + connection.edge.source;
    const prior = Array.isArray(data.h3ImageOrder) ? data.h3ImageOrder.filter(k => k !== added) : [];
    const order = new Set([...prior, ...images.map(i => i.key).filter(k => k !== added)]);
    orderH3Images(images, [...order], i => i.key);
    images.sort((a, b) => rank(a.role) - rank(b.role));
    data.h3ImageOrder = images.map(i => i.key);

    if (new Set(data.h3ImageOrder).size !== images.length) return reject();
    if (reference) {
      data.mode = 'reference-to-video';
      const result = reconcileEdgesForNodeMode(target, edges, nodes);
      if (result.removedCount) return reject();
      edges = result.edges.map((edge, i) => {
        const before = edges[i];
        if (edge === before || edge.targetHandle === 'prompt') return before;
        return { ...before, targetHandle: edge.targetHandle };
      });
      if (data.inputAssets) data.inputAssets = data.inputAssets.map(asset => ({
        ...asset, role: asset.role === 'character' || asset.role === 'scene' ? asset.role : asset.kind === 'video' ? 'ref_video' : asset.kind === 'audio' ? 'ref_audio' : 'reference',
      }));
    } else {
      if (videos || audio || images.length > (pair ? 2 : 1) || (images.length && patch.mode === 'text-to-video')) return reject();
      const last = pair && (images.length === 2 || rank(images[0]?.role) === 1) ? images.at(-1)?.key : undefined;
      edges = edges.map(e => e.target === node.id && images.some(i => i.key === 'node:' + e.source)
        ? { ...e, targetHandle: last === 'node:' + e.source ? 'last_frame' : 'first_frame' } : e);
      if (data.inputAssets) data.inputAssets = data.inputAssets.map(asset => asset.kind !== 'image' ? asset : {
        ...asset, role: last === 'asset:' + asset.id ? 'end_frame' : 'first_frame',
      });
    }
  }
  try {
    const routed = h3Video({ ...canvas, edges }, target);
    if (patch.mode && routed.data.mode !== patch.mode) return reject();
    return { node: routed, edges };
  } catch {
    return reject();
  }
}
