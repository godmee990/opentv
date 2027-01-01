import { updateShot, editShot } from './adult-shot.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getNodeDimensions } from '../../shared/canvas-graph.ts';
import { defaultAdultDirectorConfig } from '../../shared/v2/canvas-adult.ts';
import { repairAdultScriptContinuityEdges } from '../../shared/v2/canvas-adult-script.ts';
import { qualityKeys } from '../../shared/v2/quality.ts';
import { isSixSectionPrompt } from '../../shared/v2/six-section.ts';
import { visualStyles } from '../../shared/v2/visual-style.ts';
import type { McpDeps } from '../mcp/tools.ts';
import type { CanvasH3 } from '../v2/canvas-adult.ts';
import { actionStore } from '../v2/action-store.ts';
import { directorLoras } from '../v2/director-writer.ts';
import { expandAdultScript, runCanvasAdultDirectorNode } from '../v2/canvas-adult-director.ts';
import { concreteLocale } from './turn-language.ts';
import type { OpenTvToolContext } from './pi-contract.ts';
import copy from './turn-language.json' with { type: 'json' };

const id = z.string().trim().min(1);
const search = { query: z.string().trim().optional(), limit: z.number().int().positive().default(20) };
const build = z.strictObject({
  premise: id, directorNodeId: id.optional(), replaceExisting: z.boolean().optional(),
  visualStyle: z.enum(visualStyles).optional(), qualityPreset: z.enum(qualityKeys).optional(),
  loraPool: z.enum(['preferred', 'installed', 'all']).optional(),
  referenceNodeIds: z.array(id).optional(), selectedEntityIds: z.array(id).optional(),
  referenceRoles: z.record(id, z.enum(['male', 'female', 'character', 'scene', 'prop', 'other'])).optional(),
});
const render = z.strictObject({
  scriptNodeId: id, mode: z.enum(['expand_only', 'expand_and_render']).default('expand_and_render'),
  shotIndices: z.array(z.number().int().positive()).min(1).optional(),
  forceExpand: z.boolean().optional(), autoStitch: z.boolean().optional(),
});
const policies = { preferred: 'curated_first', installed: 'installed_only', all: 'all_active' } as const;
const matches = (query: string | undefined, ...values: string[]) =>
  !query || values.join(' ').toLowerCase().includes(query.toLowerCase());

type Context = OpenTvToolContext & { deps: McpDeps; update?: (text: string) => void };
function define<T extends z.ZodObject>(name: string, description: string, schema: T,
  run: (args: z.output<T>, ctx: Context) => unknown) {
  return { name: 'opentv_v2_' + name, description, parameters: z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }),
    async invoke(raw: unknown, ctx: Context) {
      const args = schema.parse(raw);
      const { projectStore, turn } = ctx.deps;
      const execute = async () => run(args, ctx);
      return turn ? turn.invoke(projectStore, 'v2_' + name, { projectId: ctx.projectId, canvasId: ctx.canvasId }, execute) : execute();
    } };
}

export const adultTools = [
  define('search_loras', 'Search eligible H3 LoRAs and performance cards. Prefer installed models.',
    z.strictObject({ ...search, installedOnly: z.boolean().optional(), ratingFilter: z.enum(['preferred', 'all']).default('preferred') }),
    ({ query, limit, installedOnly, ratingFilter }, { deps }) => {
      const rows = directorLoras(deps.executor.canvasH3.dir, policies[ratingFilter]);
      return { loras: rows.filter(l => (!installedOnly || l.installStatus === 'installed') &&
        matches(query, l.id, l.displayName, l.fileName, l.triggerWords, l.performanceCard?.summaryEn ?? '', l.performanceCard?.summaryZh ?? ''))
        .slice(0, Math.min(limit, 50)).map(({ id, displayName, fileName, installStatus, rating, quality, defaultStrength,
          triggerWords, performanceCard }) => ({ id, displayName, fileName, installStatus: installStatus ?? 'not_installed', rating,
          qualityTier: quality?.qualityTier ?? null, defaultStrength, triggerWords,
          cardSummary: (performanceCard?.summaryEn || performanceCard?.summaryZh || '').slice(0, 240) })) };
    }),
  define('search_poses', 'Find poses, downloaded reference angles and compatible LoRA bindings.',
    z.strictObject({ ...search, category: z.string().trim().optional() }), ({ query, category, limit }, { deps }) => {
      const { dir } = deps.executor.canvasH3;
      const eligible = new Set(directorLoras(dir, 'all_active').map(l => l.id));
      return { poses: actionStore(dir).list(true).filter(p => matches(category, p.categoryZh, p.englishCategory) &&
        matches(query, p.poseId, p.nameZh, p.englishTitle, p.categoryZh, p.englishCategory, ...p.searchAliases, ...p.professionalTerms))
        .slice(0, Math.min(limit, 40)).map(p => ({ poseId: p.poseId, nameZh: p.nameZh, englishTitle: p.englishTitle,
          category: p.categoryZh, images: p.images.filter(i => i.downloadStatus === 'downloaded')
            .map(({ imageId, angleZh, angleEn }) => ({ imageId, angleZh, angleEn })),
          bindings: p.bindings.filter(b => eligible.has(b.loraId)).map(({ loraId, displayName }) => ({ loraId, displayName })) })) };
    }),
  define('build_adult_storyboard', 'Plan an adult storyboard with linked image references, script, videos and editor. ' +
    'Set directorNodeId to a blank director’s ID to upgrade it to adult mode, or omit it to create one. Rebuilding requires replaceExisting.', build, storyboard),
  define('update_adult_shot', 'Edit by videoNodeId or scriptNodeId and 1-based shotIndex or shotId. Repeat per selected shot. Null clears LoRA or pose.', updateShot,
    async (args, ctx) => editShot(await current(ctx), args, ctx.deps, ctx.signal)),
  define('expand_and_render_adult', 'Expand bilingual six-section prompts and render local H3 shots in order. Shot indices start at 1.', render, sequence),
];

function cancellable({ send = fetch, ...config }: CanvasH3, signal?: AbortSignal): CanvasH3 & { send: typeof fetch } {
  return { ...config, send: (url, init) => send(url, { ...init, signal: signal && init?.signal
    ? AbortSignal.any([signal, init.signal]) : signal ?? init?.signal }) };
}

async function current({ deps, projectId, canvasId }: Context) {
  const canvas = await deps.projectStore.getCanvas(projectId, deps.turn?.binding.canvasId ?? canvasId);
  if (deps.turn && canvas.revision !== deps.turn.binding.revision) throw new Error('Canvas changed during turn');
  return canvas;
}

async function storyboard(args: z.output<typeof build>, ctx: Context) {
  const { deps: { projectStore: store, executor }, projectId, signal } = ctx;
  const canvas = await current(ctx);
  const project = await store.getProject(projectId);
  let director = canvas.nodes.find(n => n.id === args.directorNodeId);
  if (args.directorNodeId && director?.type !== 'director') {
    throw new Error('Adult director required');
  }
  if (director && !args.replaceExisting && (director.data.scriptShots?.length ||
    canvas.edges.some(e => e.source === args.directorNodeId) || canvas.nodes.some(n => n.data.adultDirectorId === args.directorNodeId))) {
    throw new Error('Existing storyboard requires replaceExisting');
  }
  if (!director) {
    const x = canvas.nodes.reduce((x, n) => Math.max(x, n.position.x + getNodeDimensions(n, {}).width + 100), 0);
    director = { id: 'director-' + randomUUID(), type: 'director', position: { x, y: 0 },
      data: { nodeType: 'director', label: 'Director', status: 'idle' } };
    canvas.nodes.push(director);
  }
  const config = director.data.adultDirector ?? defaultAdultDirectorConfig(project.aspectRatio);
  if (args.loraPool) config.storyBible.loraPoolPolicy = policies[args.loraPool];
  if (args.qualityPreset) config.qualityPreset = args.qualityPreset;
  if (args.visualStyle) config.visualStyle = config.storyBible.visualStyle = director.data.visualStyle = args.visualStyle;
  if (args.selectedEntityIds) {
    if (args.selectedEntityIds.some(id => !project.entities?.some(e => e.id === id))) throw new Error('Unknown entity');
    director.data.selectedEntityIds = args.selectedEntityIds;
  }
  for (const refId of new Set(args.referenceNodeIds)) {
    const image = canvas.nodes.find(n => n.id === refId && n.type === 'image');
    if (!image?.data.outputAssets?.some(a => a.kind === 'image')) throw new Error('Generated image required: ' + refId);
    if (!canvas.edges.some(e => e.source === refId && e.target === director.id)) {
      canvas.edges.push({ id: 'edge-' + randomUUID(), source: refId, target: director.id });
    }
    const role = args.referenceRoles && Object.hasOwn(args.referenceRoles, refId) && args.referenceRoles[refId];
    if (role) {
      config.references = config.references.filter(r => r.source !== 'upstream_image_node' || r.refId !== refId);
      config.references.push({ id: refId, source: 'upstream_image_node', refId, role, label: image.data.label });
    }
  }
  Object.assign(director.data, { prompt: args.premise, contentRating: 'adult', adultDirector: config });
  const { graph, patch } = await runCanvasAdultDirectorNode(cancellable(executor.canvasH3, signal), canvas, director, args.premise, true, project, []);
  if (!graph) throw new Error('Missing storyboard');
  Object.assign(director.data, patch, { status: 'completed' });
  const owned = graph.nodes.filter(n => n.data.adultDirectorId === director.id);
  const names = new Map(directorLoras(executor.canvasH3.dir, 'all_active').map(l => [l.id, l.displayName]));
  signal?.throwIfAborted();
  const saved = await store.updateCanvas(projectId, canvas.id, { nodes: graph.nodes, edges: graph.edges }, { expectedRevision: canvas.revision });
  return { canvasChanged: true, canvasRevision: saved.revision, directorNodeId: director.id,
    scriptNodeId: owned.find(n => n.type === 'script')!.id, editorNodeId: owned.find(n => n.type === 'editor')!.id,
    planTraceId: patch.adultDirector.planTraceId, shots: patch.scriptShots.map(s => ({
      index: s.index, shotId: s.id, videoNodeId: s.videoNodeId, title: s.title, loraId: s.loraId,
      loraName: names.get(s.loraId ?? ''), loraStrength: s.loraStrength, durationSec: s.durationSec, continuityMode: s.continuityMode,
    })) };
}

async function sequence(args: z.output<typeof render>, ctx: Context) {
  const { deps: { projectStore: store, executor }, projectId, signal, update } = ctx;
  const { scriptNodeId, shotIndices } = args;
  const progress = copy.adultProgress[concreteLocale(ctx.deps.locale) ?? 'en-US'];
  let canvas = await current(ctx);
  const script = canvas.nodes.find(n => n.id === scriptNodeId && n.type === 'script' && n.data.contentRating === 'adult');
  const shots = script?.data.scriptShots;
  if (!shots?.length || !script?.data.adultDirector) throw new Error('Adult script required');
  if (shotIndices?.some(i => !shots.some(s => s.index === i))) throw new Error('Unknown shot index');
  const selected = shots.filter(s => !shotIndices || shotIndices.includes(s.index)).sort((a,b) => a.index - b.index);
  const binding = ctx.deps.turn?.binding;
  if (binding?.executionScope === 'selected' && (args.autoStitch || selected.some(s => !s.videoNodeId || !binding.selectedNodeIds.includes(s.videoNodeId)))) {
    throw new Error('Only selected videos may be rendered');
  }
  let repaired = canvas;
  for (const shot of selected) {
    if (!shot.videoNodeId) throw new Error('Missing linked adult video');
    repaired = repairAdultScriptContinuityEdges(repaired, scriptNodeId, shot.videoNodeId);
  }
  if (repaired !== canvas) {
    signal?.throwIfAborted();
    canvas = await store.updateCanvas(projectId, canvas.id, { nodes: repaired.nodes, edges: repaired.edges },
      { expectedRevision: canvas.revision });
  }
  const { dir, send } = cancellable(executor.canvasH3, signal);
  const completed = [];
  let index: number | undefined;
  let traceId: string | null | undefined;
  try {
    for (const shot of selected) {
      signal?.throwIfAborted();
      index = shot.index;
      traceId = shot.expandTraceId;
      const node = canvas.nodes.find(n => n.id === shot.videoNodeId && n.type === 'video' &&
        n.data.contentRating === 'adult' && (!n.data.adultDirectorId || n.data.adultDirectorId === (script.data.adultDirectorId ?? script.id)));
      const video = node?.data.adultVideo;
      if (!node || !video) throw new Error('Missing linked adult video');
      if (args.forceExpand || video.ref2vaZhDirty || !isSixSectionPrompt(video.ref2vaPromptZh) ||
          !isSixSectionPrompt(video.ref2vaPromptEn) || video.ref2vaPromptZh !== shot.ref2vaPromptZh ||
          video.ref2vaPromptEn !== shot.ref2vaPromptEn) {
        update?.(progress.expand.replace('{shot}', index + '/' + shots.length));
        canvas = await expandAdultScript(dir, send, store, { projectId, canvasId: canvas.id, scriptNodeId,
          force: true, shotId: shot.id, expectedRevision: canvas.revision, onTrace: id => { traceId = id; } }, signal);
        traceId = canvas.nodes.find(n => n.id === node.id)?.data.adultVideo?.expandTraceId;
      }
      if (args.mode === 'expand_and_render') {
        update?.(progress.render.replace('{shot}', index + '/' + shots.length));
        signal?.throwIfAborted();
        const result = await executor.runNode(projectId, canvas.id, node.id, { signal, expectedRevision: canvas.revision });
        canvas = result.canvas;
        if (result.node.data.status !== 'completed') throw new Error(result.node.data.errorMessage || 'H3 render failed');
      }
      completed.push({ index, videoNodeId: node.id, traceId });
    }
    index = undefined;
    traceId = undefined;
    let editorNodeId;
    if (args.mode === 'expand_and_render' && args.autoStitch && selected.length === shots.length) {
      const editor = canvas.nodes.find(n => n.type === 'editor' && !n.data.adaptProduction &&
        shots.every(s => canvas.edges.some(e => e.source === s.videoNodeId && e.target === n.id)));
      if (editor) {
        update?.(progress.stitch);
        const result = await executor.runNode(projectId, canvas.id, editor.id, { signal, expectedRevision: canvas.revision });
        canvas = result.canvas;
        editorNodeId = editor.id;
      }
    }
    return { canvasChanged: true, canvasRevision: canvas.revision, completed, editorNodeId };
  } catch (error) {
    const reason = signal?.aborted ? 'Cancelled' : String(error);
    throw new Error(JSON.stringify({ failedShot: index, reason, traceId: traceId ?? null, completed }));
  }
}
