import { effectiveNotes, type H3Profiles } from './h3-sections.ts';
import { activeStack } from './lora.ts';
import type { CanvasDocument, CanvasNode } from './types.ts';
import { media, storyboardDirections, storyboardPlan } from './storyboard-plan.ts';
import { getDefaultNodeDimensions, getDirectorBranches } from './canvas-graph.ts';
import { decisionKey, resolveTreatment } from './treatment.ts';
import { editorPrefix, independentOrder } from './storyboard-video.ts';

export function shotTreatment(canvas: CanvasDocument, node: CanvasNode, plan: ReturnType<typeof storyboardPlan>, treatment: 'normal' | 'sensitive' | 'auto') {
  if (treatment !== 'auto' || node.data.storyboardMode !== 'independent' || plan?.mode !== 'bound') return treatment;
  const source = plan.sources[0];
  const data = source.data;
  if (data.scriptTreatment === 'normal') return 'normal';
  if (data.status === 'completed' && !data.stale && data.scriptDecision === 'general' &&
      data.decisionKey === decisionKey(canvas, source)) return 'normal';
  return treatment;
}

export function storyboardTreatment(canvas: CanvasDocument, node: CanvasNode, plan: ReturnType<typeof storyboardPlan>) {
  return shotTreatment(canvas, node, plan, resolveTreatment(canvas, node).treatment);
}

export function storyboardInput(canvas: CanvasDocument, node: CanvasNode,
  plan: NonNullable<ReturnType<typeof storyboardPlan>>, profiles: H3Profiles) {
  const treatment = storyboardTreatment(canvas, node, plan);
  const silent = !node.data.generateAudio;
  return {
    treatment,
    normal: effectiveNotes(treatment === 'sensitive' ? {} : profiles.normal, silent, plan.manifest.length > 0),
    sensitive: effectiveNotes(treatment === 'normal' ? {} : profiles.sensitive, silent, plan.manifest.length > 0),
  };
}

export function storyboardBranches(nodes: CanvasNode[], edges: CanvasDocument['edges']) {
  const branches = getDirectorBranches(nodes, edges);
  const current = branches?.current ?? new Set<string>();
  for (const editor of nodes) {
    if (editor.type !== 'editor') continue;
    const order = independentOrder(nodes, editor.id);
    if (!order?.length) continue;
    const inputs = edges.filter(e => e.target === editor.id);
    if (inputs.length !== order.length || !order.every(id => id && inputs.some(e => e.source === id))) continue;
    for (const edge of inputs) current.add(edge.source);
    current.add(editor.id);
  }
  return branches ?? (current.size ? { current, other: new Set<string>() } : undefined);
}

export function incompleteEdit(canvas: CanvasDocument, editorId: string, planned?: ReadonlySet<string>) {
  const order = independentOrder(canvas.nodes, editorId);
  if (!order) return false;
  const inputs = canvas.edges.filter(e => e.target === editorId).map(e => e.source);
  return !order.length || inputs.length !== order.length || order.some(id => {
    const video = canvas.nodes.find(n => n.id === id);
    return !id || !inputs.includes(id) || video?.type !== 'video' ||
      (!planned?.has(id) && video.data.outputAssets?.filter(a => a.kind === 'video').length !== 1);
  });
}

export function independentStoryboard(canvas: CanvasDocument, sourceId: string, template?: CanvasNode) {
  const source = canvas.nodes.find(n => n.id === sourceId);
  const shots = source?.data.scriptShots;
  if (!source || !['director', 'script'].includes(source.type) || !shots?.length ||
      shots.some(s => !s.id || !Number.isInteger(s.durationSec) || s.durationSec < 1 || s.durationSec > 15) ||
      new Set(shots.map(s => s.id)).size !== shots.length) {
    throw Error('Check shot IDs and durations (1–15 seconds).');
  }
  const byId = new Map(canvas.nodes.map(n => [n.id, n]));
  const linked = canvas.edges.filter(e => e.source === sourceId).map(e => byId.get(e.target))
    .filter(n => n?.type === 'video' && !shots.some(s => s.videoNodeId === n.id));
  if (!template && linked.length > 1) throw Error('Choose a linked video to use its settings.');
  template ??= linked[0];
  const plan = template && storyboardPlan(canvas, template);
  if (template && (!plan?.local || plan.mode === 'bound' || plan.sources.length !== 1 || plan.sources[0].id !== sourceId)) {
    throw Error('Select a single H3 storyboard.');
  }
  if (plan?.error) throw Error(plan.error);
  const refs = plan?.assets ?? [...media(canvas, source), ...source.data.inputAssets ?? []];
  const inputAssets: CanvasNode['data']['inputAssets'] = refs.map(a => ({ ...a,
    role: a.kind === 'video' ? 'ref_video' : a.kind === 'audio' ? 'ref_audio' : 'reference' }));
  const settings = template?.data;
  const aspectRatio = settings?.aspectRatio ?? source.data.aspectRatio ?? '9:16';
  const resolution = settings?.resolution ?? '480p';
  const editorId = editorPrefix + source.id;
  const prefix = 'story-clip-' + source.id.length + '-' + source.id + '-';
  const videoIds = shots.map(s => prefix + encodeURIComponent(s.id));
  const size = getDefaultNodeDimensions('video', aspectRatio);
  const x = Math.max(...canvas.nodes.map(n => n.position.x + (n.width ?? 460))) + 100;
  const step = size.height + 64;
  const added: CanvasNode[] = [];
  const scriptShots = shots.map((shot, i) => {
    const id = videoIds[i];
    const existing = byId.get(id);
    if (existing && (existing.type !== 'video' || existing.data.storyboardMode !== 'independent')) {
      throw Error('Shot node ID already in use.');
    }
    if (!existing) added.push({
      id, type: 'video', position: { x, y: source.position.y + (i - (shots.length - 1) / 2) * step },
      data: {
        nodeType: 'video', label: shot.title, status: 'idle', storyboardMode: 'independent',
        providerId: 'local-minimax-h3', model: inputAssets.length ? 'local/minimax-h3-ref2va' : 'local/minimax-h3-fl2va',
        mode: inputAssets.length ? 'reference-to-video' : 'text-to-video', inputAssets,
        prompt: settings?.prompt ?? '', negativePrompt: settings?.negativePrompt, presets: settings?.presets,
        aspectRatio, resolution, loras: settings?.loras, seed: settings?.seed, fps: settings?.fps, generateAudio: settings?.generateAudio ?? false,
        videoTreatment: settings?.videoTreatment ?? 'auto', durationSec: shot.durationSec,
      },
    });
    return { ...shot, videoNodeId: id };
  });
  const editor = byId.get(editorId);
  if (editor && editor.type !== 'editor') throw Error('Editor node ID already in use.');
  if (!editor) added.push({
    id: editorId, type: 'editor', position: { x: x + size.width + 100, y: source.position.y },
    data: { nodeType: 'editor', label: source.data.label + ' · Editor', status: 'idle',
      aspectRatio, resolution, keepClipAudio: true, burnSubtitles: false },
  });
  const edges = canvas.edges.filter(e => e.target !== editorId || !e.source.startsWith(prefix));
  for (const id of videoIds) {
    edges.push({ id: 'edge-' + id, source: id, target: editorId });
  }
  const nodes = canvas.nodes.map(n => n === source ? { ...n, data: { ...n.data, scriptShots } } : n);
  nodes.push(...added);
  return { canvas: { ...canvas, nodes, edges }, videoIds, editorId };
}

export function pendingStoryboardNodes(canvas: CanvasDocument, ids: string[], profiles?: H3Profiles) {
  const editorId = ids.find(id => id.startsWith(editorPrefix));
  if (!editorId || !ids.every(id => id === editorId || id.startsWith('story-clip-'))) return ids;
  return independentScope({ canvas, videoIds: ids.filter(id => id !== editorId), editorId }, profiles);
}

export function independentScope({ canvas, videoIds, editorId }: ReturnType<typeof independentStoryboard>, profiles: H3Profiles = { normal: {}, sensitive: {} }) {
  const byId = new Map(canvas.nodes.map(n => [n.id, n]));
  const pending = videoIds.filter(id => {
    const video = byId.get(id)!;
    const plan = storyboardPlan(canvas, video);
    if (plan?.mode !== 'bound' || !plan.local || plan.error || (video.data.batchCount ?? 1) !== 1) {
      throw Error(plan?.error ?? 'Each shot requires one local H3 video.');
    }
    const data = video.data;
    if (data.status !== 'completed' || data.stale || !data.outputAssets?.some(a => a.kind === 'video')) return true;
    const take = data.takeHistory?.[data.activeTakeIndex ?? -1];
    const stack = activeStack(data.loras);
    if (stack.length || take?.lora) {
      const selected = take?.lora?.comparison?.arm === 'A' ? [] : take?.lora?.stack ?? [];
      if (!take || take.lora?.seed !== data.seed || JSON.stringify(stack) !== JSON.stringify(selected)) return true;
    }
    const input = storyboardInput(canvas, video, plan, profiles);
    const customized = Object.keys(input.normal).length || Object.keys(input.sensitive).length;
    if (!take) return !!customized;
    const directions = storyboardDirections(plan.segments[0], plan.manifest, !data.generateAudio, data.prompt?.trim());
    if (take.storyboardInput) return take.storyboardInput !== JSON.stringify([input, directions]);
    if (customized) return true;
    return take.durationSec !== plan.durationSec || (!data.presets && take.prompt !== directions);
  });
  return [...pending, editorId];
}
