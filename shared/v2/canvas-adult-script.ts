import { inferProjectVisualStyle, resolveRecommendedLoraStrength, strengthAfterStyleChange } from './visual-style.ts';
import type { CanvasDocument, CanvasNode, ProjectMetadata, ScriptShot } from '../types.ts';
import { adultInputs, defaultAdultDirectorConfig, defaultAdultVideoConfig } from './canvas-adult.ts';

function belongsTo(script: CanvasNode, video: CanvasNode) {
  return !video.data.adultDirectorId || video.data.adultDirectorId === (script.data.adultDirectorId ?? script.id);
}

export function adultScriptForVideo(canvas: CanvasDocument, video: CanvasNode) {
  return canvas.nodes.find(n => n.type === 'script' && n.data.contentRating === 'adult' &&
    belongsTo(n, video) && n.data.scriptShots?.some(s => s.videoNodeId === video.id));
}

export function syncAdultVideoContinuity(canvas: CanvasDocument, video: CanvasNode) {
  const script = adultScriptForVideo(canvas, video);
  return script ? repairAdultScriptContinuityEdges(canvas, script.id, video.id) : canvas;
}

export function repairAdultScriptContinuityEdges(canvas: CanvasDocument, scriptId: string, onlyVideoId?: string) {
  const nodes = new Map(canvas.nodes.map(n => [n.id, n]));
  const script = nodes.get(scriptId);
  if (script?.type !== 'script' || script.data.contentRating !== 'adult' || !script.data.scriptShots) return canvas;
  const ordered = [...script.data.scriptShots].sort((a, b) => a.index - b.index);
  const videos = ordered.map(shot => {
    const node = shot.videoNodeId && nodes.get(shot.videoNodeId);
    if (node && node.type === 'video' && node.data.contentRating === 'adult' &&
      node.data.adultVideo && belongsTo(script, node)) return node;
  });
  const updates = new Map<ScriptShot, ScriptShot>();
  let edges = canvas.edges;
  for (const [i, shot] of ordered.entries()) {
    const video = videos[i];
    if (!video || (onlyVideoId && video.id !== onlyVideoId)) continue;
    const target = video.id;
    const mode = video.data.adultVideo!.continuityMode;
    if (mode !== shot.continuityMode) updates.set(shot, { ...shot, continuityMode: mode });
    if (!edges.some(e => e.source === scriptId && e.target === target)) {
      edges = [...edges, { id: 'script-' + target, source: scriptId, target }];
    }
    const previous = videos[i - 1];
    const id = 'continuity-' + target;
    if (mode === 'none') {
      const managed = edges.filter(e => e.target === target && e.id?.startsWith('continuity-'));
      if (managed.length) edges = edges.filter(e => !managed.includes(e));
    } else if (previous && previous.id !== target) {
      const incoming = edges.filter(e => e.target === target &&
        (e.id === id || nodes.get(e.source)?.type === 'video'));
      if (onlyVideoId) {
        const linked = incoming.find(e => e.source === previous.id);
        const keep = edges.filter(e => e !== linked && !(e.target === target && e.id?.startsWith('continuity-')));
        if (linked && linked === incoming[0] && keep.length === edges.length - 1) continue;
        edges = [linked ?? { id, source: previous.id, target }, ...keep];
        continue;
      }
      if (incoming.length === 1 && incoming[0].source === previous.id) continue;
      edges = [...edges.filter(e => !incoming.includes(e)), { id, source: previous.id, target }];
    }
  }
  if (!updates.size && edges === canvas.edges) return canvas;
  const scriptShots = script.data.scriptShots.map(s => updates.get(s) ?? s);
  return { ...canvas, edges, nodes: updates.size ? canvas.nodes.map(n => n === script
    ? { ...script, data: { ...script.data, scriptShots } } : n) : canvas.nodes };
}

export function syncAdultScript(canvas: CanvasDocument, script: CanvasNode, previous: ScriptShot[] = [],
  { refresh, project, previousStyle }: { refresh?: boolean; project?: ProjectMetadata | null; previousStyle?: ScriptShot['visualStyle'] } = {}) {
  const resolved = inferProjectVisualStyle({ project, canvas, node: script });
  const config = script.data.adultDirector ?? defaultAdultDirectorConfig();
  const owner = script.data.adultDirectorId ?? script.id;
  const nodes = [...canvas.nodes];
  const links = [...canvas.edges];
  const existing = new Map(nodes.filter(n => n.type === 'video' && n.data.contentRating === 'adult' &&
    belongsTo(script, n))
    .map(n => [n.id, n]));
  const { images, video: prior } = adultInputs(canvas, owner);
  let editor = nodes.find(n => n.type === 'editor' && n.data.adultDirectorId === owner);
  const shots = (script.data.scriptShots ?? []).map((shot, index) => {
    if (shot.videoNodeId && existing.has(shot.videoNodeId)) return shot;
    const width = Math.max(620, (script.width ?? 0) + 100);
    if (!editor) {
      editor = { id: 'editor-' + crypto.randomUUID(), type: 'editor',
        position: { x: script.position.x + 2 * width, y: script.position.y },
        data: { nodeType: 'editor', label: 'Editor', status: 'idle', adultDirectorId: owner } };
      nodes.push(editor);
    }
    const id = 'video-' + crypto.randomUUID();
    const video: CanvasNode = { id, type: 'video',
      position: { x: script.position.x + width, y: script.position.y + index * 640 },
      data: { nodeType: 'video', label: shot.title, status: 'idle', adultDirectorId: owner, contentRating: 'adult',
        model: 'local/minimax-h3-ref2va', providerId: 'local-minimax-h3' } };
    existing.set(id, video);
    nodes.push(video);
    for (const source of [script, ...images]) links.push({ id: 'edge-' + crypto.randomUUID(), source: source.id, target: id });
    links.push({ id: 'edge-' + crypto.randomUUID(), source: id, target: editor.id });
    return { ...shot, videoNodeId: id };
  });
  const positions = shots.map(s => existing.get(s.videoNodeId!)!.position).sort((a, b) => a.y - b.y || a.x - b.x);
  const reordered = previous.length === shots.length && previous.some((s, i) => s.id !== shots[i].id);
  const videos = new Map<string, CanvasNode>();
  const old = new Map(previous.map((s, i) => [s.id, { shot: s, before: previous[i - 1]?.id }]));
  let invalidateNext = false;
  const updated = shots.map((input, index) => {
    const video = existing.get(input.videoNodeId!)!;
    const busy = ['running', 'queued', 'waiting'].includes(video.data.status);
    const visualStyle = busy ? input.visualStyle : config.visualStyle ?? input.visualStyle;
    const style = visualStyle && visualStyle !== 'auto' ? visualStyle : resolved;
    const shot = { ...input, visualStyle, index: index + 1, continuityMode: index ? input.continuityMode ?? 'none' : 'none' as const };
    const prev = shots[index - 1];
    const original = old.get(shot.id);
    if (!busy && !video.data.adultVideo && input.loraStrength == null) {
      shot.loraStrength = resolveRecommendedLoraStrength(style);
    } else if (!busy && input.visualStyle !== visualStyle) {
      const before = input.visualStyle === 'auto' ? previousStyle : input.visualStyle;
      shot.loraStrength = strengthAfterStyleChange(before, style, video.data.adultVideo?.loraStrength ?? input.loraStrength ?? 0.8);
    } else if (!busy && original && original.shot.loraId !== shot.loraId) {
      shot.loraStrength = resolveRecommendedLoraStrength(style, input.loraStrength);
    }
    const changed = refresh || !original || JSON.stringify(original.shot) !== JSON.stringify(shot);
    if (!busy && (changed || invalidateNext || original?.before !== prev?.id)) {
      shot.ref2vaPromptZh = shot.ref2vaPromptEn = '';
      shot.expandTraceId = shot.translateTraceId = null;
    }
    const unchanged = !changed && !invalidateNext && !reordered && original?.before === prev?.id;
    invalidateNext = changed;
    const references = [...config.references];
    if (prior) references.push({ id: prior.id, source: 'upstream_video_last_frame', refId: prior.id,
      role: 'prev_last_frame', label: prior.data.label });
    if (shot.poseImageId && shot.poseId) references.push({ id: shot.poseImageId, source: 'pose_image',
      refId: shot.poseImageId, poseId: shot.poseId, role: 'pose', label: shot.poseId });
    const keepStrength = original && original.shot.visualStyle === shot.visualStyle
      && original.shot.loraId === shot.loraId && original.shot.loraStrength === shot.loraStrength;
    const adultVideo = { ...defaultAdultVideoConfig(), ...video.data.adultVideo, references,
      visualStyle: original?.shot.visualStyle === shot.visualStyle ? video.data.adultVideo?.visualStyle ?? shot.visualStyle : shot.visualStyle,
      loraId: shot.loraId ?? null, loraStrength: (keepStrength ? video.data.adultVideo?.loraStrength : undefined)
        ?? shot.loraStrength ?? resolveRecommendedLoraStrength(style),
      includeTriggerWords: shot.includeTriggerWords ?? true, customTriggerWords: shot.customTriggerWords,
      qualityPreset: shot.qualityPreset ?? config.qualityPreset, durationSec: shot.durationSec, continuityMode: shot.continuityMode,
      ref2vaPromptZh: shot.ref2vaPromptZh ?? '', ref2vaPromptEn: shot.ref2vaPromptEn ?? '',
      expandTraceId: shot.expandTraceId, translateTraceId: shot.translateTraceId, ref2vaZhDirty: false };
    videos.set(video.id, busy || (unchanged && video.data.adultVideo) ? video : { ...video, position: reordered ? positions[index] : video.position,
      data: { ...video.data, adultVideo,
      prompt: shot.visualPrompt, durationSec: shot.durationSec } });
    return shot;
  });
  const updatedNodes = nodes.map(n => n.id === script.id ? { ...script, data: { ...script.data, scriptShots: updated } }
    : videos.get(n.id) ?? n);
  const { nodes: synced, edges } = repairAdultScriptContinuityEdges({ ...canvas, nodes: updatedNodes, edges: links }, script.id);
  return { nodes: synced, edges };
}
