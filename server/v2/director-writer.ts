import { inferProjectVisualStyle, resolveRecommendedLoraStrength, visualStyles } from '../../shared/v2/visual-style.ts';
import { guardStyle, styleDirection } from './visual-style.ts';
import { referenceGuidance, rolePolicy } from './reference-guidance.ts';
import type { compileCanvasAdultManifest } from '../../shared/v2/canvas-adult.ts';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { phases, type DirectorShot, type StoryBible } from '../../shared/v2/director-studio.ts';
import { buildRef2vaManifest, type Lora } from '../../shared/v2/lab.ts';
import { outputSize, type QualityPreset } from '../../shared/v2/quality.ts';
import { actionStore } from './action-store.ts';
import { cardCatalog, readCard } from './card-store.ts';
import { shotReferences } from './director-references.ts';
import { labStore, LabError, strength } from './lab-store.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter } from './llm-gateway.ts';
import { resolvePromptSlot } from './prompt-registry.ts';
import { settingsStore } from './settings.ts';

const notes = z.object({ castNotes: z.string(), wardrobeProgression: z.string(), sceneDescription: z.string(),
  lightingStyle: z.string(), cameraStyle: z.string(), soundscapeTone: z.string() });
export const bibleSchema = notes.extend({ visualStyle: z.enum(visualStyles).optional(), premise: z.string(), targetDurationSec: z.int().min(10).max(180),
  loraPoolPolicy: z.enum(['curated_first', 'installed_only', 'all_active']), sceneAssetId: z.string().min(1).nullable() });
const planSchema = z.object({ storyBible: notes.partial(), shots: z.array(z.object({
  title: z.string(), phase: z.enum(phases), durationSec: z.number().transform(n => Math.min(15, Math.max(5, Math.round(n)))),
  loraId: z.string().trim().nullish(),
  loraStrength: strength.optional(), poseId: z.string().nullish(), poseImageId: z.string().nullish(),
  shotScript: z.string().trim().min(1), transitionNote: z.string().default(''),
})).min(2).max(36) });
const headers = ['subject_definitions', 'summary', 'retention_analysis',
  'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
const section = z.string().refine(text => {
  const found = Array.from(text.matchAll(/^\s*([a-z_]+)\s*:/gim), m => m[1].toLowerCase())
    .filter(key => headers.includes(key));
  return found.length === headers.length && found.every((key, i) => key === headers[i]);
});

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  for (const candidate of [trimmed, fenced?.[1]]) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return JSON.parse(trimmed.slice(trimmed.indexOf('{'), trimmed.lastIndexOf('}') + 1));
}

type Base = Pick<DirectorShot, 'sessionId' | 'selectedAssetIds'>;
type ProjectContext = {
  entities: { name: string; kind: string; description: string; visualPrompt: string; selected: boolean }[];
  styles: string[];
  styleExamples: string[];
};

type Manifest = ReturnType<typeof compileCanvasAdultManifest>;

export function newShot(base: Base, index: number, preset: QualityPreset): DirectorShot {
  const now = new Date().toISOString();
  return { ...outputSize(preset), sessionId: base.sessionId, selectedAssetIds: base.selectedAssetIds,
    shotIndex: index, shotId: randomUUID(), createdAt: now, updatedAt: now, durationSec: 5, seed: null,
    title: '', phase: 'main_act', transitionNote: '', continuityMode: index === 1 ? 'none' : 'prev_last_frame',
    continuityFrameOffsetSec: 0.15, continuityFramePath: null, continuityStale: false, polishTraceId: null,
    error: null, poseId: null, poseImageId: null, loraId: null, loraStrength: 0.8, includeTriggerWords: true,
    useLoraCard: true, customTriggerWords: null, ref2vaPromptZh: '', ref2vaZhDirty: false, translateTraceId: null,
    shotScript: '', jobType: 'standard', ref2vaPrompt: '', expandTraceId: null, runId: null, status: 'draft' };
}

function candidates(dir: string, bible: StoryBible) {
  const installed = (a: Lora) => Number(a.installStatus === 'installed');
  const rank = (a: Lora) => a.rating === 'excellent' ? 3 : a.rating === 'good' ? 2 : 1;
  const rows = cardCatalog(dir, labStore(dir).loras.active()).filter(a => a.catalogRole === 'lora' &&
    a.rating !== 'rejected' && a.quality?.pipelineFit !== 'incompatible' &&
    (bible.loraPoolPolicy !== 'installed_only' || installed(a)));
  const curated = rows.filter(a => rank(a) > 1 || ['S','A'].includes(a.quality?.qualityTier ?? ''));
  const pool = bible.loraPoolPolicy === 'curated_first' && curated.length ? curated : rows;
  return pool.sort((a,b) => rank(b) - rank(a) || installed(b) - installed(a)
    || (b.quality?.qualityScore ?? 0) - (a.quality?.qualityScore ?? 0)).slice(0, 40);
}

export function directorWriter(dir: string, send: typeof fetch) {
  async function ask(name: string, payload: unknown, frame?: { path: string; refTag: string }) {
    const config = settingsStore(dir).read().openrouter;
    const promptSlotId = 'v2.director.' + name;
    const image = frame && await readFile(join(dir, frame.path));
    const result = await callOpenRouter(config, auditStore(dir), {
      entryPoint: 'director.' + name, promptSlotId, model: config.sensitiveModel || config.defaultModel,
      params: { temperature: 0.3, maxTokens: 4096, responseFormat: { type: 'json_object' } },
      messages: [{ role: 'system', text: resolvePromptSlot(promptSlotId, {}, dir).effectivePrompt },
        { role: 'user', text: JSON.stringify(payload), attachments: frame && image ? [{ kind: 'image',
          name: 'prev_last_frame.jpg', mimeType: 'image/jpeg', refTag: frame.refTag, byteSize: image.length }] : undefined }],
    }, send, image ? ['data:image/jpeg;base64,' + image.toString('base64')] : []);
    const reason = result.rawResponse?.finishReason;
    if (reason === 'length' || reason === 'error') throw new LabError('Incomplete response (finishReason: ' + reason + ') · ' + result.traceId, 502);
    if (result.status !== 'ok') throw new LabError((result.upstreamError?.message || 'Screenwriter failed') + ' · ' + result.traceId, 502);
    try {
      return { data: parseJsonObject(result.rawResponse?.text ?? ''), traceId: result.traceId };
    } catch {
      throw new LabError('Expected screenwriter JSON · ' + result.traceId, 502);
    }
  }

  async function plan(base: Base, storyBible: StoryBible, preset: QualityPreset, shotCountHint?: number, manifest?: Manifest, projectContext?: ProjectContext) {
    const visualStyle = inferProjectVisualStyle({ visualStyle: storyBible.visualStyle, premise: storyBible.premise });
    const pool = candidates(dir, storyBible);
    if (!pool.length) throw new LabError('No eligible LoRA');
    const poses = actionStore(dir).list(true);
    const catalog = pool.map(({ id, displayName, rating, quality, installStatus, triggerWords, performanceCard: card }) => ({
      loraId: id, displayName, rating, tier: quality?.qualityTier, installed: installStatus === 'installed',
      triggers: triggerWords.slice(0, 180), cardSummary: card?.summaryEn.slice(0, 240) || card?.summaryZh.slice(0, 240) || '',
      cameraCues: card?.cameraAnglesEn.slice(0, 2) ?? [], soundCues: card?.soundCuesEn.slice(0, 2) ?? [],
    }));
    const actions = poses.map(p => ({ poseId: p.poseId, name: p.nameZh, angles: p.images
      .filter(i => i.downloadStatus === 'downloaded').map(i => [i.imageId, i.angleEn]),
      loras: p.bindings.filter(b => pool.some(a => a.id === b.loraId)).map(b => b.loraId) }));
    const { data, traceId } = await ask('sequence_plan', { storyBible, 'USER DIRECTION': styleDirection(storyBible.visualStyle),
      shotCountHint, catalog, actions, manifest,
      projectContext, referenceRules: manifest?.map(referenceGuidance),
      continuity: projectContext && 'Use the exact project characters, prioritizing selected entities. Keep their names, appearance, wardrobe, scene and art style in castNotes, wardrobeProgression, sceneDescription and every shot. Use image prompt examples only as art style cues. Never substitute generic actors or change illustrated styles to live action.',
    });
    const result = planSchema.safeParse(data);
    if (!result.success) throw new LabError('Invalid shot plan · ' + traceId, 502);
    const shots = result.data.shots.sort((a,b) => phases.indexOf(a.phase) - phases.indexOf(b.phase)).map((row, i) => {
      const pose = poses.find(p => p.poseId === row.poseId);
      const lora = pool.find(a => a.id === row.loraId) ?? pool.find(a => pose?.bindings.some(b => b.loraId === a.id)) ?? pool[0];
      return { ...newShot(base, i + 1, preset), ...row, status: 'script_ready' as const, poseId: pose?.poseId ?? null,
        poseImageId: pose?.images.find(a => a.imageId === row.poseImageId && a.downloadStatus === 'downloaded')?.imageId ?? null,
        loraId: lora.id, customTriggerWords: lora.triggerWords,
        loraStrength: resolveRecommendedLoraStrength(visualStyle, row.loraStrength ?? lora.defaultStrength) };
    });
    if (shots.some(s => s.phase === 'climax') && !shots.some(s => s.phase === 'warmup' || s.phase === 'buildup')) {
      throw new LabError('Plan needs a lead-in before climax · ' + traceId, 502);
    }
    const target = Math.max(5 * shots.length, Math.min(15 * shots.length, storyBible.targetDurationSec));
    let remaining = target - shots.reduce((sum, shot) => sum + shot.durationSec, 0);
    while (remaining) {
      for (const shot of shots) {
        const step = Math.sign(remaining);
        if (shot.durationSec + step < 5 || shot.durationSec + step > 15) continue;
        shot.durationSec += step;
        remaining -= step;
        if (!remaining) break;
      }
    }
    const bible = { ...storyBible, ...result.data.storyBible };
    if (projectContext) {
      const { entities, styles } = projectContext;
      for (const entity of entities) {
        const field = entity.kind === 'character' ? 'castNotes' : 'sceneDescription';
        const details = [entity.name, entity.description, entity.visualPrompt].filter(Boolean).join(' · ');
        if (!bible[field].includes(details)) bible[field] = [details, bible[field]].filter(Boolean).join('\n');
      }
      for (const style of styles) {
        if (!bible.sceneDescription.includes(style)) bible.sceneDescription = [style, bible.sceneDescription].filter(Boolean).join('\n');
      }
    }
    return { shots, storyBible: bible, traceId };
  }

  async function expand(storyBible: StoryBible, s: DirectorShot, prev?: DirectorShot, polish = false, canvasManifest?: Manifest) {
    if (!s.loraId || !s.shotScript.trim()) throw new LabError('Choose a LoRA and write a script');
    const item = labStore(dir).loras.requireActive(s.loraId);
    if (item.rating === 'rejected') throw new LabError('Rejected LoRA');
    const manifest = canvasManifest ?? buildRef2vaManifest(shotReferences(dir, s, !polish));
    const frame = manifest.find(a => a.id === 'prev_last_frame');
    if (polish && (!frame || !s.continuityFramePath || !s.ref2vaPrompt || !s.ref2vaPromptZh)) {
      throw new LabError('Extract a frame and expand both prompts first');
    }
    const { data, traceId } = await ask(polish ? 'continuity_polish' : 'sequence_expand', {
      storyBible, 'USER DIRECTION': styleDirection(storyBible.visualStyle), previous: prev && { shotScript: prev.shotScript, transitionNote: prev.transitionNote },
      title: s.title, phase: s.phase, durationSec: s.durationSec, shotScript: s.shotScript, transitionNote: s.transitionNote,
      loraId: item.id, card: s.useLoraCard ? readCard(dir, item.id) : undefined,
      triggers: s.includeTriggerWords ? s.customTriggerWords ?? item.triggerWords : '', manifest,
      rolePolicy, referenceRules: manifest.map(referenceGuidance),
      prompts: polish ? { ref2vaPromptZh: s.ref2vaPromptZh, ref2vaPromptEn: s.ref2vaPrompt } : undefined,
    }, polish && frame ? { path: s.continuityFramePath!, refTag: frame.refTag } : undefined);
    const parsed = z.object({ ref2vaPromptZh: section, ref2vaPromptEn: section }).safeParse(data);
    if (!parsed.success) throw new LabError('Expected two six-section prompts · ' + traceId, 502);
    return { ...s, ref2vaPrompt: guardStyle(parsed.data.ref2vaPromptEn, storyBible.visualStyle),
      ref2vaPromptZh: guardStyle(parsed.data.ref2vaPromptZh, storyBible.visualStyle, 'zh'),
      ref2vaZhDirty: false, translateTraceId: null, expandTraceId: polish ? s.expandTraceId : traceId,
      polishTraceId: polish ? traceId : null, status: 'ref2va_ready' as const, error: null };
  }
  return { plan, expand };
}
