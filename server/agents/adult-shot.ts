import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CanvasDocument, ScriptShot } from '../../shared/types.ts';
import { adultInputs, compileCanvasAdultManifest, type AdultVideoConfig } from '../../shared/v2/canvas-adult.ts';
import { adultScriptForVideo, repairAdultScriptContinuityEdges } from '../../shared/v2/canvas-adult-script.ts';
import { continuityModes } from '../../shared/v2/director-studio.ts';
import { qualityKeys } from '../../shared/v2/quality.ts';
import { inferProjectVisualStyle, resolveRecommendedLoraStrength, visualStyles } from '../../shared/v2/visual-style.ts';
import type { McpDeps } from '../mcp/tools.ts';
import { actionStore } from '../v2/action-store.ts';
import { directorLoras } from '../v2/director-writer.ts';

const id = z.string().trim().min(1);
export const updateShot = z.strictObject({
  videoNodeId: id.optional(), scriptNodeId: id.optional(), shotIndex: z.int().positive().optional(), shotId: id.optional(),
  title: id.optional(), prompt: id.optional(), loraId: id.nullish(), loraStrength: z.number().min(0).max(2).optional(),
  includeTriggerWords: z.boolean().optional(), customTriggerWords: z.string().nullish(),
  poseId: id.nullish(), poseImageId: id.nullish(), durationSec: z.int().min(5).max(15).optional(),
  visualStyle: z.enum(visualStyles).optional(), continuityMode: z.enum(continuityModes).optional(),
  qualityPreset: z.enum(qualityKeys).optional(), addReferenceNodeIds: z.array(id).optional(), removeReferenceIds: z.array(id).optional(),
});
type Edit = z.output<typeof updateShot>;

function references(canvas: CanvasDocument, shot: ScriptShot, video: AdultVideoConfig, edit: Edit, dir: string) {
  const target = shot.videoNodeId!;
  const remove = new Set(edit.removeReferenceIds);
  for (const ref of video.references) {
    if (remove.has(ref.id) && ref.source === 'upstream_image_node') remove.add(ref.refId);
  }
  video.references = video.references.filter(ref => !remove.has(ref.id) && !remove.has(ref.refId));
  canvas.edges = canvas.edges.filter(e => e.target !== target || !remove.has(e.source) ||
    !canvas.nodes.some(n => n.id === e.source && n.type === 'image'));
  for (const source of new Set(edit.addReferenceNodeIds)) {
    const image = canvas.nodes.find(n => n.id === source && n.type === 'image');
    if (!image?.data.outputAssets?.some(a => a.kind === 'image')) throw new Error('Generated image required');
    if (!canvas.edges.some(e => e.target === target && e.source === source)) {
      canvas.edges.push({ id: 'edge-' + randomUUID(), source, target });
    }
  }
  if (shot.poseImageId && remove.has(shot.poseImageId)) shot.poseImageId = null;
  if (edit.poseId === undefined && edit.poseImageId === undefined) return;
  const poses = actionStore(dir).list(true);
  const poseId = edit.poseId === undefined ? shot.poseId : edit.poseId;
  const pose = poses.find(p => p.poseId === poseId || (poseId == null && edit.poseId !== null &&
    p.images.some(i => i.imageId === edit.poseImageId)));
  if (poseId && !pose) throw new Error('Unknown pose');
  const images = pose?.images.filter(i => i.downloadStatus === 'downloaded') ?? [];
  const imageId = edit.poseImageId === undefined
    ? poseId === shot.poseId ? shot.poseImageId : images[0]?.imageId
    : edit.poseImageId;
  const image = images.find(i => i.imageId === imageId);
  if (imageId && !image) throw new Error('Pose image unavailable');
  const previousImage = shot.poseImageId;
  shot.poseId = pose?.poseId ?? null;
  shot.poseImageId = image?.imageId ?? null;
  video.references = video.references.filter(r => r.source !== 'pose_image' || r.refId !== previousImage);
  if (pose && image) video.references.push({ id: image.imageId, source: 'pose_image', role: 'pose',
    refId: image.imageId, poseId: pose.poseId, label: pose.englishTitle });
}

export async function editShot(canvas: CanvasDocument, edit: Edit, deps: McpDeps, signal?: AbortSignal) {
  const { videoNodeId, scriptNodeId, shotId, shotIndex, title, prompt, poseId, poseImageId,
    addReferenceNodeIds, removeReferenceIds, ...patch } = edit;
  if (!videoNodeId && !(scriptNodeId && (shotId || shotIndex))) throw new Error('Specify a video or script and shot');
  const matches = canvas.nodes.filter(n => n.type === 'script' && n.data.contentRating === 'adult' &&
    (!scriptNodeId || n.id === scriptNodeId)).flatMap(script => (script.data.scriptShots ?? [])
    .filter(s => (!shotIndex || s.index === shotIndex) && (!shotId || s.id === shotId) &&
      (!videoNodeId || s.videoNodeId === videoNodeId)).map(shot => ({ script, shot })));
  if (matches.length !== 1) throw new Error('Expected exactly one adult shot');
  const [{ script, shot }] = matches;
  const node = canvas.nodes.find(n => n.id === shot.videoNodeId && n.type === 'video' && n.data.contentRating === 'adult');
  const video = node?.data.adultVideo;
  if (!node || !video || adultScriptForVideo(canvas, node) !== script) throw new Error('Missing linked adult video');
  const binding = deps.turn?.binding;
  if (binding?.executionScope === 'selected' && !binding.selectedNodeIds.includes(node.id)) throw new Error('Video outside selection');
  if (['running', 'queued', 'waiting'].includes(node.data.status)) throw new Error('Shot is busy');
  const { dir } = deps.executor.canvasH3;
  const loraId = patch.loraId === undefined ? video.loraId : patch.loraId;
  const lora = loraId ? directorLoras(dir, 'all_active').find(l => l.id === loraId) : undefined;
  if (patch.loraId && !lora) throw new Error('Unknown or ineligible H3 LoRA');
  const snapshot = () => JSON.stringify([shot, { ...video, loraName: undefined }, node.data.prompt, node.data.label,
    adultInputs(canvas, node.id).images.map(n => n.id)]);
  const before = snapshot();
  const reset = loraId !== video.loraId || (patch.visualStyle !== undefined && patch.visualStyle !== video.visualStyle);
  if (title) node.data.label = shot.title = title;
  if (prompt) node.data.prompt = shot.scene = shot.visualPrompt = prompt;
  if (patch.durationSec) node.data.durationSec = patch.durationSec;
  if (patch.visualStyle) node.data.visualStyle = video.visualStyle = patch.visualStyle;
  if (patch.loraId !== undefined) video.loraName = lora?.displayName;
  if (reset && patch.loraStrength === undefined) {
    const project = await deps.projectStore.getProject(canvas.projectId);
    const style = inferProjectVisualStyle({ project, canvas, node, visualStyle: patch.visualStyle });
    patch.loraStrength = resolveRecommendedLoraStrength(style, lora?.defaultStrength);
  }
  Object.assign(video, patch);
  Object.assign(shot, patch);
  references(canvas, shot, video, { poseId, poseImageId, addReferenceNodeIds, removeReferenceIds }, dir);
  if (before !== snapshot()) {
    shot.expandTraceId = video.expandTraceId = null;
    shot.translateTraceId = video.translateTraceId = null;
    video.ref2vaZhDirty = false;
    shot.ref2vaPromptZh = shot.ref2vaPromptEn = video.ref2vaPromptZh = video.ref2vaPromptEn = '';
  }
  const graph = repairAdultScriptContinuityEdges(canvas, script.id, node.id);
  const { images, video: upstream } = adultInputs(graph, node.id);
  if (video.continuityMode !== 'none' && !upstream) throw new Error('Connect a previous video first');
  compileCanvasAdultManifest(images, upstream, video.references, video.continuityMode);
  signal?.throwIfAborted();
  const saved = await deps.projectStore.updateCanvas(canvas.projectId, canvas.id, { nodes: graph.nodes, edges: graph.edges },
    { expectedRevision: canvas.revision });
  return { canvasChanged: true, canvasRevision: saved.revision, scriptNodeId: script.id, videoNodeId: node.id,
    shotIndex: shot.index, shotId: shot.id, loraId, loraName: lora?.displayName ?? video.loraName ?? null,
    loraStrength: video.loraStrength, continuityMode: video.continuityMode, visualStyle: video.visualStyle ?? 'auto',
    needsReexpand: !video.expandTraceId || !!video.ref2vaZhDirty };
}
