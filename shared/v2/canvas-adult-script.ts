import { inferProjectVisualStyle, resolveRecommendedLoraStrength, strengthAfterStyleChange } from './visual-style.ts';
import type { CanvasDocument, CanvasNode, ProjectMetadata, ScriptShot } from '../types.ts';
import { adultInputs, defaultAdultDirectorConfig, defaultAdultVideoConfig } from './canvas-adult.ts';

export function syncAdultScript(canvas: CanvasDocument, script: CanvasNode, previous: ScriptShot[] = [],
  { refresh, project, previousStyle }: { refresh?: boolean; project?: ProjectMetadata | null; previousStyle?: ScriptShot['visualStyle'] } = {}) {
  const resolved = inferProjectVisualStyle({ project, canvas, node: script });
  const config = script.data.adultDirector ?? defaultAdultDirectorConfig();
  const owner = script.data.adultDirectorId ?? script.id;
  const nodes = [...canvas.nodes];
  const links = [...canvas.edges];
  const linked = new Set(links.filter(e => e.source === script.id).map(e => e.target));
  const existing = new Map(nodes.filter(n => n.type === 'video' && n.data.contentRating === 'adult' && linked.has(n.id))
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
  const ids = new Set(shots.map(s => s.videoNodeId).filter(Boolean));
  const edges = links.filter(e => !(ids.has(e.source) && ids.has(e.target)));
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
      qualityPreset: config.qualityPreset, durationSec: shot.durationSec, continuityMode: shot.continuityMode,
      ref2vaPromptZh: shot.ref2vaPromptZh ?? '', ref2vaPromptEn: shot.ref2vaPromptEn ?? '',
      expandTraceId: shot.expandTraceId, translateTraceId: shot.translateTraceId, ref2vaZhDirty: false };
    videos.set(video.id, busy || unchanged ? video : { ...video, position: reordered ? positions[index] : video.position,
      data: { ...video.data, adultVideo,
      prompt: shot.visualPrompt, durationSec: shot.durationSec } });
    if (prev?.videoNodeId && videos.has(prev.videoNodeId) && shot.continuityMode !== 'none') {
      edges.push({ id: 'continuity-' + video.id, source: prev.videoNodeId, target: video.id });
    }
    return shot;
  });
  const updatedNodes = nodes.map(n => n.id === script.id ? { ...script, data: { ...script.data, scriptShots: updated } }
    : videos.get(n.id) ?? n);
  return { nodes: updatedNodes, edges };
}
