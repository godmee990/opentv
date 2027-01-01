import { inferProjectVisualStyle } from '../../shared/v2/visual-style.ts';
import { projectQuality } from '../../shared/v2/quality.ts';
import { getNodeDimensions } from '../../shared/canvas-graph.ts';
import { randomUUID } from 'node:crypto';
import type { CanvasDocument, CanvasNode, ProjectMetadata, ScriptShot } from '../../shared/types.ts';
import { adultInputs, compileCanvasAdultManifest, defaultAdultDirectorConfig } from '../../shared/v2/canvas-adult.ts';
import { syncAdultScript } from '../../shared/v2/canvas-adult-script.ts';
import type { ProjectStore } from '../projects/store.ts';
import type { CanvasH3 } from './canvas-adult.ts';
import { bibleSchema, directorWriter, newShot } from './director-writer.ts';
import { LabError } from './lab-store.ts';

export async function runCanvasAdultDirectorNode({ dir, send = fetch }: CanvasH3, canvas: CanvasDocument,
  director: CanvasNode, premise: string, build: boolean, project: ProjectMetadata, presets: string[]) {
  const saved = director.data.adultDirector ?? defaultAdultDirectorConfig();
  const { qualityPreset } = projectQuality(project.aspectRatio, saved.qualityPreset);
  const visualStyle = inferProjectVisualStyle({ project, canvas, node: director, premise: [premise, ...presets].join('\n') });
  const config = { ...saved, qualityPreset, visualStyle };
  const selected = new Set([...(director.data.presets?.characterIds ?? []), ...(canvas.consistencyLock?.characterIds ?? [])]);
  const chosen = project.entities?.filter(e => director.data.selectedEntityIds?.includes(e.id));
  const entities = (chosen?.length ? chosen : (project.entities ?? []).filter(e => e.kind !== 'prop'))
    .map(({ id, name, kind, description, visualPrompt }) => ({
      name, kind, description, visualPrompt, selected: !!chosen?.length || selected.has(id) || premise.includes(name),
    })).sort((a, b) => Number(b.selected) - Number(a.selected));
  const styles = [canvas.consistencyLock?.stylePrompt, canvas.consistencyLock?.styleId, ...presets,
    ...canvas.nodes.filter(n => n.type === 'image').flatMap(n => n.data.presets?.styleIds ?? [n.data.presets?.styleId])]
    .filter((s): s is string => !!s);
  const imagePrompts = chosen?.length ? [] : canvas.nodes.filter(n => n.type === 'image' && n.data.outputAssets?.length)
    .map(n => n.data.prompt?.trim().slice(0, 320)).filter((s): s is string => !!s);
  const projectContext = { entities, styles: [...new Set(styles)], styleExamples: [...new Set(imagePrompts)].slice(0, 6) };
  const story = config.storyBible;
  const bible = bibleSchema.parse({
    ...story, visualStyle,
    ...(chosen?.length && config.planTraceId ? { castNotes: '', wardrobeProgression: '', sceneDescription: '', sceneAssetId: null } : {}),
    premise: director.data.prompt?.trim() || story.premise || premise,
  });
  const { images, video } = adultInputs(canvas, director.id);
  const manifest = compileCanvasAdultManifest(images, video, config.references, 'prev_last_frame');
  const plan = await directorWriter(dir, send).plan({ sessionId: director.id, selectedAssetIds: [] },
    bible, qualityPreset, undefined, manifest, projectContext);
  const adultDirector = { ...config, storyBible: plan.storyBible, planTraceId: plan.traceId };
  const scriptShots: ScriptShot[] = plan.shots.map(s => ({
    id: s.shotId, visualStyle, index: s.shotIndex, title: s.title, scene: s.shotScript, visualPrompt: s.shotScript,
    durationSec: s.durationSec, loraId: s.loraId, loraStrength: s.loraStrength, includeTriggerWords: true,
    customTriggerWords: s.customTriggerWords, poseId: s.poseId, poseImageId: s.poseImageId,
    phase: s.phase, continuityMode: s.continuityMode, transitionNote: s.transitionNote,
  }));
  const patch = { scriptShots, adultDirector, outputText: scriptShots.map(s => s.visualPrompt).join('\n') };
  if (!build) return { patch };
  const owned = canvas.nodes.filter(n => n.data.adultDirectorId === director.id);
  const removed = new Set(owned.filter(n => n.type !== 'editor').map(n => n.id));
  const nodes = canvas.nodes.filter(n => !removed.has(n.id));
  const edges = canvas.edges.filter(e => !removed.has(e.source) && !removed.has(e.target));
  const x = director.position.x + getNodeDimensions(director, {}).width + 100;
  let y = director.position.y;
  for (const node of [...nodes].sort((a, b) => a.position.y - b.position.y)) {
    if (node.data.adultDirectorId === director.id || node.position.x > x + 1800) continue;
    const size = getNodeDimensions(node, {});
    if (node.position.x + size.width + 60 <= x || node.position.y > y + scriptShots.length * 640) continue;
    y = Math.max(y, node.position.y + size.height + 80);
  }
  const script: CanvasNode = { id: 'script-' + randomUUID(), type: 'script',
    position: { x, y },
    data: { ...patch, nodeType: 'script', label: 'Script', status: 'idle', adultDirectorId: director.id,
      contentRating: 'adult', mode: 'manual' } };
  nodes.push(script);
  edges.push({ id: 'edge-' + randomUUID(), source: director.id, target: script.id });
  const graph = syncAdultScript({ ...canvas, nodes, edges }, script);
  patch.scriptShots = graph.nodes.find(n => n.id === script.id)!.data.scriptShots!;
  for (const n of graph.nodes) {
    if (n.data.adultDirectorId !== director.id || !n.data.adultVideo) continue;
    const { images, video } = adultInputs(graph, n.id);
    compileCanvasAdultManifest(images, video, n.data.adultVideo.references, n.data.adultVideo.continuityMode);
  }
  return { patch, graph };
}

export async function expandAdultScript(dir: string, send: typeof fetch, store: ProjectStore,
  input: { projectId: string; canvasId: string; scriptNodeId: string; force?: boolean; shotId?: string; expectedRevision?: string; onTrace?: (id: string) => void }, signal?: AbortSignal) {
  const { projectId, canvasId, scriptNodeId } = input;
  const canvas = await store.getCanvas(projectId, canvasId);
  if (input.expectedRevision && canvas.revision !== input.expectedRevision) throw new LabError('Canvas changed during expansion');
  const script = canvas.nodes.find(n => n.id === scriptNodeId && n.type === 'script' && n.data.contentRating === 'adult');
  const config = script?.data.adultDirector;
  if (!config || !script?.data.scriptShots?.length) throw new LabError('Adult script required');
  if (input.shotId && !script.data.scriptShots.some(s => s.id === input.shotId)) throw new LabError('Shot unavailable');
  const project = await store.getProject(projectId);
  const writer = directorWriter(dir, send, input.onTrace);
  const bible = bibleSchema.parse(config.storyBible);
  const shots = script.data.scriptShots.map(s => ({ ...newShot({ sessionId: script.id, selectedAssetIds: [] },
    s.index, config.qualityPreset), ...s, shotScript: s.visualPrompt, shotId: s.id }));
  for (const [i, shot] of shots.entries()) {
    if (input.shotId && shot.id !== input.shotId) continue;
    const node = canvas.nodes.find(n => n.id === shot.videoNodeId && n.type === 'video' && n.data.contentRating === 'adult');
    const options = node?.data.adultVideo;
    if (!node || !options || !canvas.edges.some(e => e.source === script.id && e.target === node.id)) {
      throw new LabError('Missing linked adult video');
    }
    if (!input.force && shot.ref2vaPromptZh && shot.ref2vaPromptEn && options.expandTraceId === shot.expandTraceId) continue;
    const { images, video } = adultInputs(canvas, node.id);
    if (options.continuityMode !== 'none' && !video) throw new LabError('Missing previous video');
    const manifest = compileCanvasAdultManifest(images, video, options.references, options.continuityMode);
    const visualStyle = inferProjectVisualStyle({ project, canvas, node });
    signal?.throwIfAborted();
    const result = await writer.expand({ ...bible, visualStyle }, { ...shot, ...options }, shots[i - 1], false, manifest);
    const patch = { ref2vaPromptZh: result.ref2vaPromptZh, ref2vaPromptEn: result.ref2vaPrompt,
      expandTraceId: result.expandTraceId, translateTraceId: null };
    Object.assign(script.data.scriptShots[i], patch);
    Object.assign(options, patch, { ref2vaZhDirty: false });
  }
  signal?.throwIfAborted();
  return store.updateCanvas(projectId, canvasId, { nodes: canvas.nodes }, { expectedRevision: canvas.revision });
}
