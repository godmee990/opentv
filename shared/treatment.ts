import type { CanvasDocument, CanvasNode } from './types.ts';

export const sensitiveWriter = { providerId: 'openrouter', model: 'google/gemini-3-flash-preview' } as const;

export function resolveSensitiveWriter(value: unknown) {
  if (value && typeof value === 'object' && 'model' in value && 'providerId' in value &&
      typeof value.model === 'string' && value.model.trim() &&
      typeof value.providerId === 'string' && value.providerId.trim()) {
    return { model: value.model.trim(), providerId: value.providerId.trim() };
  }
  return sensitiveWriter;
}

function choice(node: CanvasNode) {
  if (node.type === 'script' || node.type === 'director') return node.data.scriptTreatment ?? 'auto';
  if (node.type === 'video') return node.data.videoTreatment ?? 'auto';
  return 'auto';
}

function parents(canvas: CanvasDocument) {
  const incoming = new Map<string, Set<string>>();
  function link(source: string, target: string) {
    if (!incoming.has(target)) incoming.set(target, new Set());
    incoming.get(target)!.add(source);
  }
  for (const edge of canvas.edges) link(edge.source, edge.target);
  for (const node of canvas.nodes) {
    for (const shot of node.data.scriptShots ?? []) {
      if (shot.videoNodeId) link(node.id, shot.videoNodeId);
    }
  }
  return incoming;
}

export function decisionKey(canvas: CanvasDocument, node: CanvasNode, incoming = parents(canvas)) {
  const { prompt, negativePrompt, mode, inputAssets, presets } = node.data;
  const assets = (refs: CanvasNode['data']['inputAssets']) =>
    refs?.map(a => [a.id, a.sourceProjectId, a.relativePath, a.kind, a.role]);
  const sources = canvas.nodes.filter(n => incoming.get(node.id)?.has(n.id)).map(({ id, data }) => [
    id, data.prompt, data.outputText, assets(data.outputAssets), assets(data.inputAssets),
    data.scriptShots,
  ]);
  const input = JSON.stringify([prompt, negativePrompt, mode, assets(inputAssets), presets, sources,
    ...(node.data.loras?.length ? [node.data.loras, node.data.seed] : [])]);
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
  return hash.toString(36);
}

export function resolveTreatment(canvas: CanvasDocument | undefined, node: CanvasNode) {
  const selected = choice(node);
  if (!canvas || selected !== 'auto' || (node.type !== 'director' && node.type !== 'script' && node.type !== 'video')) {
    return { treatment: selected, sensitive: selected === 'sensitive', inherited: false };
  }
  const incoming = parents(canvas);
  const byId = new Map(canvas.nodes.map(n => [n.id, n]));
  const current = (n: CanvasNode) => {
    const d = n.data;
    if (d.status !== 'completed' || d.stale || (n.type !== 'video' ? d.scriptDecision : d.videoDecision) !== 'sensitive') return false;
    if (d.decisionKey) return d.decisionKey === decisionKey(canvas, n, incoming);
    const take = d.takeHistory?.[d.activeTakeIndex ?? -1];
    return n.type === 'script' && !incoming.has(n.id) && !!take && take.prompt === d.prompt && take.textContent === d.outputText;
  };

  const seen = new Set([node.id]);
  const pending = [node.id];
  while (pending.length) {
    for (const id of incoming.get(pending.pop()!) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const source = byId.get(id);
      if (!source || choice(source) === 'normal') continue;
      if (choice(source) === 'sensitive' || current(source)) {
        return { treatment: 'sensitive' as const, sensitive: true, inherited: true };
      }
      pending.push(id);
    }
  }
  return { treatment: selected, sensitive: current(node), inherited: false };
}
