import { inferProjectVisualStyle, resolveRecommendedLoraStrength, visualStyles } from '../../shared/v2/visual-style.ts';
import { guardStyle, styleDirection } from './visual-style.ts';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Hono } from 'hono';
import { z } from 'zod';
import type { CanvasDocument, CanvasNode } from '../../shared/types.ts';
import { adultInputs, compileCanvasAdultManifest, defaultAdultVideoConfig, referenceRoles, upstreamVideoAsset } from '../../shared/v2/canvas-adult.ts';
import { buildFl2vaPrompt, continuityModes } from '../../shared/v2/director-studio.ts';
import type { ReferenceAsset } from '../../shared/v2/lab.ts';
import { outputSize, projectQuality, qualityKeys } from '../../shared/v2/quality.ts';
import { inferAssetKindFromFilename, type ProjectStore } from '../projects/store.ts';
import { cardContext, readCard } from './card-store.ts';
import { lastFrame } from './director-media.ts';
import { applyContinuityTag } from './director-references.ts';
import { predominantlyChinese, translateScript } from './director-translate.ts';
import { labEngine } from './lab-routes.ts';
import { LabError, labStore } from './lab-store.ts';
import { auditStore } from './llm-audit-store.ts';
import { settingsStore } from './settings.ts';

const reference = z.object({
  id: z.string(), refId: z.string(), role: z.enum(referenceRoles), label: z.string(), poseId: z.string().optional(),
  source: z.enum(['v2_asset', 'pose_image', 'project_asset', 'upstream_image_node', 'upstream_video_last_frame']),
});
const config = z.object({
  visualStyle: z.enum(visualStyles).optional(),
  loraId: z.string().nullable(), loraStrength: z.number().min(0).max(2), includeTriggerWords: z.boolean(),
  useLoraCard: z.boolean(), customTriggerWords: z.string().nullish(), continuityMode: z.enum(continuityModes),
  continuityFrameOffsetSec: z.number().min(0).max(15), qualityPreset: z.enum(qualityKeys),
  durationSec: z.int().min(5).max(15), jobType: z.enum(['standard', 'replacement']),
  ref2vaPromptEn: z.string(), ref2vaPromptZh: z.string(), references: z.array(reference),
});
const request = z.object({
  projectId: z.string().optional(), canvasId: z.string().optional(), nodeId: z.string().optional(),
  prompt: z.string().optional(), adultVideo: config.partial().optional(), upstreamImages: z.array(reference).optional(),
});

function prepare(dir: string, input: z.infer<typeof request>, canvas?: CanvasDocument) {
  const node = canvas?.nodes.find(n => n.id === input.nodeId);
  if (canvas && node?.type !== 'video') throw new LabError('Video node unavailable');
  const options = config.parse({ ...defaultAdultVideoConfig(), ...node?.data.adultVideo, ...input.adultVideo });
  const { images, video } = canvas && node ? adultInputs(canvas, node.id) : { images: input.upstreamImages ?? [], video: undefined };
  if (!video && options.continuityMode !== 'none') throw new LabError('Connect an upstream video');
  const manifest = compileCanvasAdultManifest(images, video, options.references, options.continuityMode);
  const item = options.loraId ? labStore(dir).loras.requireActive(options.loraId) : undefined;
  if (item?.rating === 'rejected') throw new LabError('Rejected LoRA');
  const triggers = options.includeTriggerWords ? (options.customTriggerWords ?? item?.triggerWords ?? '').trim() : '';
  const lora = item && { ...item, triggerWords: triggers };
  const userDraft = input.prompt ?? node?.data.prompt ?? '';
  const shot = { userDraft, loraId: item?.id ?? '', jobType: options.jobType, contentMode: 'sensitive' as const,
    includeTriggerWords: options.includeTriggerWords, assetIds: manifest.map(m => m.refId) };
  return { node, options, manifest, shot, lora, triggers, previousId: video?.id };
}

async function canvasFrame(dir: string, store: ProjectStore, projectId: string, path: string, offset: number) {
  if (inferAssetKindFromFilename(path) !== 'video') throw new LabError('Expected a video');
  const source = await store.resolveAssetAbsolutePath(projectId, path).catch(() => {
    throw new LabError('Invalid project video');
  });
  const info = statSync(source, { throwIfNoEntry: false });
  if (!info?.isFile()) throw new LabError('Video unavailable', 404);
  const cacheKey = createHash('sha256').update(JSON.stringify([source, info.mtimeMs, info.size, offset])).digest('hex');
  return lastFrame(dir, 'canvas', { source, cacheKey }, offset);
}

async function resolveFiles(dir: string, scratch: string, prepared: ReturnType<typeof prepare>,
  store?: ProjectStore, projectId?: string, canvas?: CanvasDocument, locked = false) {
  const files: ReferenceAsset[] = [];
  await mkdir(join(dir, scratch), { recursive: true });
  for (const ref of prepared.manifest) {
    const frame = ref.source === 'upstream_video_last_frame';
    if (locked && ref.refId !== prepared.previousId) continue;
    let storagePath: string;
    if (ref.source === 'v2_asset') {
      const asset = labStore(dir).assets.get(ref.refId);
      if (asset.mediaKind !== 'image') throw new LabError('Expected an image');
      storagePath = asset.storagePath;
    } else if (ref.source === 'pose_image') {
      const row = auditStore(dir).run(db => db.prepare(`SELECT local_orig_path FROM v2_action_pose_images
        WHERE image_id=? AND pose_id=? AND download_status='downloaded'`).get(ref.refId, ref.poseId ?? ''));
      if (!row?.local_orig_path) throw new LabError('Pose image unavailable');
      storagePath = String(row.local_orig_path);
    } else {
      if (!store || !projectId) throw new LabError('Project required for connected references');
      const node = canvas?.nodes.find(n => n.id === ref.refId);
      const asset = frame ? upstreamVideoAsset(node) : node?.data.outputAssets?.find(a => a.kind === 'image')
        ?? node?.data.inputAssets?.find(a => a.kind === 'image');
      const path = ref.source === 'project_asset' ? ref.refId : asset?.relativePath;
      if (!path) throw new LabError('Missing reference: ' + ref.label);
      if (frame) {
        storagePath = await canvasFrame(dir, store, projectId, path, prepared.options.continuityFrameOffsetSec);
      } else {
        const source = await store.resolveAssetAbsolutePath(projectId, path);
        storagePath = join(scratch, files.length + extname(source));
        await copyFile(source, join(dir, storagePath));
      }
    }
    const ext = extname(storagePath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) throw new LabError('Unsupported reference image');
    files.push({
      id: frame && ref.refId === prepared.previousId ? 'prev_last_frame' : ref.refId, fileName: ref.role + ' ' + ref.label + ext,
      referenceRole: ref.role, slotRole: 'other', sortOrder: files.length, storagePath, label: ref.label, mediaKind: 'image',
      mimeType: 'image/' + (ext === '.jpg' ? 'jpeg' : ext.slice(1)), enabledByDefault: false,
      byteSize: (await stat(join(dir, storagePath))).size, createdAt: '',
    });
  }
  return files;
}

export function canvasAdultRoutes(dir: string, send: typeof fetch, store?: ProjectStore) {
  const api = new Hono();
  api.onError((err, c) => {
    if (err instanceof LabError) return c.json({ error: err.message }, err.status);
    if (err instanceof z.ZodError || err instanceof RangeError || err instanceof SyntaxError) {
      return c.json({ error: 'Invalid canvas video settings or reference count' }, 400);
    }
    return c.json({ error: 'Cannot prepare canvas video' }, 500);
  });
  api.get('/last-frame', async c => {
    if (!store) throw new LabError('Project store required');
    const { projectId, relativePath, offset } = z.object({
      projectId: z.string().min(1), relativePath: z.string().min(1), offset: z.coerce.number().min(0).max(15).default(0.15),
    }).parse(c.req.query());
    const frame = await canvasFrame(dir, store, projectId, relativePath, offset);
    return c.body(await readFile(join(dir, frame)), 200, {
      'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600',
    });
  });
  api.post('/expand-script', async c => {
    if (!store) throw new LabError('Project store required');
    const input = z.object({ projectId: z.string().min(1), canvasId: z.string().min(1),
      scriptNodeId: z.string().min(1), force: z.boolean().optional(), shotId: z.string().optional() }).parse(await c.req.json());
    const { expandAdultScript } = await import('./canvas-adult-director.ts');
    return c.json(await expandAdultScript(dir, send, store, input, c.req.raw.signal));
  });
  api.post('/translate', async c => {
    const { textZh, model, visualStyle } = z.object({
      visualStyle: z.enum(visualStyles).optional(), textZh: z.string().trim().min(1), model: z.string().optional() }).parse(await c.req.json());
    const { text, ...result } = await translateScript(dir, send, { mode: 'single', model: model ?? null }, textZh, 'English');
    return c.json({ ...result, ref2vaPromptEn: guardStyle(text, visualStyle) });
  });
  api.post('/expand', async c => {
    const input = request.parse(await c.req.json());
    const canvas = input.projectId && store ? await store.getCanvas(input.projectId, input.canvasId) : undefined;
    const prepared = prepare(dir, input, canvas);
    const { manifest, shot, options, lora, node } = prepared;
    const project = input.projectId && store ? await store.getProject(input.projectId) : undefined;
    const style = inferProjectVisualStyle({ project, canvas, node, visualStyle: options.visualStyle, premise: shot.userDraft });
    shot.userDraft = styleDirection(style) + '\n' + shot.userDraft;
    if (options.useLoraCard && lora) shot.userDraft += cardContext(readCard(dir, lora.id));
    const scratch = 'canvas-' + randomUUID();
    try {
      const pending = manifest.find(ref => ref.source === 'upstream_video_last_frame' &&
        ref.refId === prepared.previousId && !upstreamVideoAsset(canvas?.nodes.find(n => n.id === ref.refId)));
      if (pending) shot.userDraft += '\n' + pending.refTag + ' (prev_last_frame): reserved for the previous shot’s last frame at render time.';
      const files = await resolveFiles(dir, scratch, pending ? { ...prepared, manifest: manifest.filter(ref => ref !== pending) }
        : prepared, store, input.projectId, canvas);
      const result = await labEngine(dir, dir, send).expand(shot, files, lora);
      const source = result.expandedPrompt.trim();
      const zh = predominantlyChinese(source);
      const guarded = guardStyle(source, style, zh ? 'zh' : 'en');
      const translation = source ? await translateScript(dir, send, { mode: 'sequence', model: null },
        guarded, zh ? 'English' : 'Simplified Chinese') : undefined;
      return c.json({ manifest, expandTraceId: result.traceId, translateTraceId: translation?.traceId ?? null,
        status: translation?.status ?? result.status, upstreamError: translation?.upstreamError ?? result.upstreamError,
        ref2vaPromptZh: zh ? guarded : guardStyle(translation?.text ?? '', style, 'zh'),
        ref2vaPromptEn: zh ? guardStyle(translation?.text ?? '', style) : guarded });
    } finally {
      await rm(join(dir, scratch), { recursive: true, force: true });
    }
  });
  return api;
}

export interface CanvasH3 { dir: string; configDir?: string; send?: typeof fetch }

export async function runCanvasAdultVideoNode({ dir, configDir = dir, send = fetch }: CanvasH3,
  store: ProjectStore, projectId: string, canvas: CanvasDocument, node: CanvasNode,
  signal: AbortSignal, progress: (percent: number) => void) {
  const prepared = prepare(dir, { nodeId: node.id, adultVideo: node.data.adultVideo, prompt: node.data.prompt }, canvas);
  const { options, manifest, shot, lora, triggers } = prepared;
  if (lora && lora.installStatus !== 'installed') throw new LabError('Install the selected LoRA');
  const locked = options.continuityMode === 'prev_last_frame_first';
  const tag = manifest.find(ref => ref.source === 'upstream_video_last_frame' && ref.refId === prepared.previousId)?.refTag;
  const en = options.ref2vaPromptEn.trim();
  let finalPrompt = en;
  if (locked) finalPrompt = buildFl2vaPrompt(en, shot.userDraft, triggers);
  else if (tag && en) finalPrompt = applyContinuityTag(en, tag, false);
  if (!finalPrompt) throw new LabError('Missing H3 prompt');
  const scratch = 'canvas-' + randomUUID();
  const project = await store.getProject(projectId);
  const style = inferProjectVisualStyle({ project, canvas, node });
  finalPrompt = guardStyle(finalPrompt, style);
  if (node.data.adultVideo?.loraStrength == null) options.loraStrength = resolveRecommendedLoraStrength(style, lora?.defaultStrength);
  const size = outputSize(projectQuality(project.aspectRatio, options.qualityPreset).qualityPreset);
  const engine = labEngine(dir, configDir, (url, init) => send(url, { ...init,
    signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal }));
  try {
    const files = await resolveFiles(dir, scratch, prepared, store, projectId, canvas, locked);
    signal.throwIfAborted();
    let run = await engine.submit({
      ...shot, ...size, ...(locked && { h3Mode: 'fl2va' }), assetIds: files.map(f => f.id),
      durationSec: options.durationSec, seed: node.data.seed ?? randomInt(2147483647),
      finalPrompt, loraStrength: options.loraStrength, llmTraceId: null, reusedPromptFromRunId: null,
    }, files, lora, signal);
    try {
      while (run.status === 'running' || run.status === 'queued') {
        progress(Math.min(95, run.progressPercent ?? 10));
        await delay(1000, undefined, { signal });
        run = await engine.advance(run, undefined, signal);
      }
      signal.throwIfAborted();
    } finally {
      if (signal.aborted && run.h3JobId) {
        const { comfyUrl } = settingsStore(dir).read().localH3;
        void send(comfyUrl + '/interrupt', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: run.h3JobId }),
        }).catch(() => console.warn('H3 interrupt failed'));
        labStore(dir).runs.save(run.runId, { ...run, status: 'failed', stage: 'failed', error: 'Cancelled' });
      }
    }
    if (!run.outputVideoPath || run.status !== 'succeeded') throw new LabError(run.error || 'H3 rendering failed');
    const model = locked ? 'local/minimax-h3-fl2va' : 'local/minimax-h3-ref2va';
    const buffer = await readFile(join(dir, run.outputVideoPath));
    signal.throwIfAborted();
    const asset = await store.saveAssetBuffer(projectId, {
      buffer, filename: run.runId + '.mp4', kind: 'video', category: 'video', role: 'clip', mimeType: 'video/mp4',
      canvasId: canvas.id, nodeId: node.id, model, prompt: finalPrompt, source: 'generated',
    });
    return { asset, model, prompt: finalPrompt, resolution: size.width + 'x' + size.height, durationSec: options.durationSec };
  } finally {
    await rm(join(dir, scratch), { recursive: true, force: true });
  }
}
