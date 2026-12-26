import { h3Opening, h3Role, orderH3Images } from '../../shared/h3-opening.ts';
import { mediaBaseName } from '../../shared/media-refs.ts';
import { NodeValidationError } from '../../shared/node-validation.ts';
import { formatSlotLabel, mentionLabels } from '../../shared/prompt-mentions.ts';
import { referenceManifest } from '../../shared/storyboard-plan.ts';
import type { AssetRef, CanvasDocument, CanvasNode } from '../../shared/types.ts';

export interface InputMeta {
  label: string;
  relativePath: string;
  asset?: AssetRef;
  source?: CanvasNode;
}

function dockSlots(canvas: CanvasDocument, node: CanvasNode) {
  const ids = new Set(canvas.edges.filter(e => e.target === node.id).map(e => e.source));
  const opening = h3Opening(canvas, node);
  const sources = opening?.entries.map(e => e.source) ?? canvas.nodes.filter(n => ids.has(n.id));
  const items = [
    ...sources.map(n => ({ key: 'node:' + n.id, kind: n.data.outputAssets?.[0]?.kind ?? n.type })),
    ...(node.data.inputAssets ?? []).map(a => ({ key: 'asset:' + a.id, kind: a.kind })),
  ];
  if (!opening && Array.isArray(node.data.h3ImageOrder)) {
    const images = orderH3Images(items.filter(i => i.kind === 'image'), node.data.h3ImageOrder, i => i.key);
    for (const [i, item] of items.entries()) if (item.kind === 'image') items[i] = images.shift()!;
  }
  const labels = items.map(({ kind }, i) => ({
    slotLabel: formatSlotLabel(kind, i + 1, true), altSlotLabel: formatSlotLabel(kind, i + 1, false),
  }));
  const { metaMap } = mentionLabels(canvas.nodes.filter(n => n.id !== node.id), node.data.inputAssets ?? [], labels);
  return new Map(items.map((item, i) => [item.key, [labels[i].slotLabel, labels[i].altSlotLabel,
    item.key.startsWith('node:') && metaMap.get(item.key.slice(5))?.token]]));
}

export interface SubmissionInputs {
  referenceImagePaths: string[];
  videoClipPaths: { path: string }[];
  audioTracks: { path: string }[];
  pathMeta: Map<string, InputMeta>;
  promptParts: string[];
}

export function h3Submission(canvas: CanvasDocument, node: CanvasNode, text: string,
  upstream: SubmissionInputs, story: boolean, soundtracks?: boolean[]) {
  const slots = dockSlots(canvas, node);
  const manifest = referenceManifest(upstream.referenceImagePaths, upstream.videoClipPaths.map(v => v.path),
    upstream.audioTracks.map(a => a.path), soundtracks);
  const inputs = manifest.map(item => {
    const meta = upstream.pathMeta.get(item.input);
    const source = meta?.source;
    const asset = meta?.asset;
    const key = source ? 'node:' + source.id : 'asset:' + asset?.id;
    const slot = slots.get(key) ?? [];
    const label = source?.data.label;
    const name = label && asset && label !== asset.name ? label + ' · ' + asset.name : label || meta?.label || item.label;
    const aliases = [label, meta?.label, asset?.name, asset?.id, source?.id, meta?.relativePath,
      meta && mediaBaseName(meta.relativePath), ...slot].filter((a): a is string => !!a);
    const role = item.kind === 'audio' ? 'audio' as const : item.kind === 'video' ? 'motion' as const
      : asset ? h3Role(node, asset, source) : 'character' as const;
    return { tag: item.label, soundtrack: item.kind === 'video' ? item.soundtrack : undefined,
      name, role, aliases, assetId: asset?.id, sourceId: source?.id };
  });
  const tags = new Set(inputs.flatMap(i => [i.tag, i.soundtrack]));
  for (const [tag] of text.matchAll(/<(?:Picture|Video|Audio) \d+>/g)) {
    if (!tags.has(tag)) throw new NodeValidationError('Missing H3 reference ' + tag);
  }
  let prompt = text.replace(/@\[([^\]\r\n]+)\]/g, (raw, token: string) => {
    const matches = inputs.filter(i => i.aliases.some(a => a.trim().toLowerCase() === token.trim().toLowerCase()));
    if (matches.length !== 1) throw new NodeValidationError((matches.length ? 'Ambiguous' : 'Missing') +
      ' H3 reference ' + raw + '. Reattach it or use a numbered tag.');
    return matches[0].tag;
  });
  if (!story && !h3Opening(canvas, node)) {
    const cast = inputs.filter(i => i.role === 'character').map(i => i.tag);
    const guidance = inputs.flatMap(i => {
      if (i.role === 'scene') return [i.tag + ' guides the setting and composition.'];
      if (i.role === 'motion' && i.tag.startsWith('<Picture')) return [i.tag + ' guides pose and motion only.'];
      return [];
    });
    if (cast.length) guidance.push(cast.join(', ') + (cast.length > 1
      ? ' guide distinct character identities together in the same scene.' : ' guides character identity.'));
    if (guidance.length) prompt = [...guidance, 'Use these as references, not as sequential frames.', '', prompt].join('\n');
  }
  return { inputs, prompt };
}
