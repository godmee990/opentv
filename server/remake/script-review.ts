import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import * as z from 'zod';
import { planShotTiming } from '../../shared/adapt-timing.ts';
import { dialogueText } from '../../shared/scene-dialogue.ts';
import type { AdaptedCharacterSpec, AdaptedSceneSpec, AdaptedShotSpec } from '../../shared/remake-types.ts';
import type { ModelDescriptor } from '../../shared/types.ts';
import { loadCreativeSopBundle } from './creative-sop.ts';
import type { Generate } from './episode-agent.ts';
import { sceneDialogueProblem } from './scene-plan.ts';
import { canConnectShots, continuityDirection, cutToNextSchema } from './shot-continuity.ts';

interface ReviewInput {
  shots: AdaptedShotSpec[];
  characters: AdaptedCharacterSpec[];
  scenes: AdaptedSceneSpec[];
  logline: string;
  adaptedTitle?: string;
  userPrompt: string;
  selectedModel?: ModelDescriptor;
  generate: Generate;
  models: string[];
}

const prompt = z.string().trim().min(1).max(8000);
const response = z.strictObject({
  titleCorrection: z.strictObject({
    claim: z.string().trim().min(1),
    index: z.number().int().positive(),
    evidence: z.string().trim().min(2),
    issue: z.string().trim().min(1),
    replacement: z.string().trim().min(1).max(256).regex(/^[^\r\n]+$/),
  }).nullish(),
  edits: z.array(z.object({
    index: z.number().int().positive(),
    evidence: z.string().trim().min(2),
    issue: z.string().trim().min(1),
    patch: z.strictObject({
      camera: prompt.max(256).optional(),
      visualPrompt: prompt.optional(),
      motionPrompt: prompt.optional(),
      dialogue: prompt.optional(),
      cutToNext: cutToNextSchema.nullable().optional(),
    }),
  })),
});

function reviewInstructions(staged: boolean) {
  const sop = loadCreativeSopBundle();
  return resolvePromptSlot('opentv.review', {
    screenwritingSop: sop.screenwritingSop, directorSop: sop.directorSop,
    editRules: staged
      ? resolvePromptSlot('opentv.review.staged').effectivePrompt
      : continuityDirection() + resolvePromptSlot('opentv.review.shots').effectivePrompt,
  }).effectivePrompt;
}

function requestedTitle(userPrompt: string, title: string) {
  try {
    const direction = JSON.parse(userPrompt)?.customDirection;
    return typeof direction === 'string' && direction.includes(title);
  } catch {
    return userPrompt.includes(title);
  }
}

function hasEvidence(shot: AdaptedShotSpec, quote: string) {
  return [shot.title, shot.camera, shot.visualPrompt, shot.motionPrompt, shot.dialogue,
    shot.speakerName, ...Object.values(shot.cutToNext ?? {})].some(value => value?.includes(quote));
}

// Keep every original event and quote for cross-scene checks, but don't send
// the editor unused source camera notes, thumbnail metadata or pretty printing.
function reviewContext(userPrompt: string) {
  try {
    const context = JSON.parse(userPrompt);
    const source = context?.referenceAnalysis;
    if (Array.isArray(source?.beats)) {
      source.beats = source.beats.map(({ index, summary, keyLine }: Record<string, unknown>) => ({ index, summary, keyLine }));
    }
    return JSON.stringify(context);
  } catch {
    return userPrompt;
  }
}

// The provider may wrap a parser/timeout failure as ADAPT_LLM_FAILED.
// Return only the category: upstream errors can contain prompts or account data.
function reviewFailure(error: unknown): 'truncated' | 'timeout' | 'malformed' | 'provider' {
  const cause = error as { code?: unknown; name?: unknown; message?: unknown } | null;
  const message = typeof cause?.message === 'string' ? cause.message : typeof error === 'string' ? error : '';
  if (/模型输出未完成|输出被截断|finish[_ ]?reason\W+(?:length|max_tokens)|truncated/i.test(message)) return 'truncated';
  if (cause?.name === 'TimeoutError' || cause?.code === 'ETIMEDOUT' || /timed?\s*out|超时/i.test(message)) return 'timeout';
  if (cause?.code === 'ADAPT_PARSE_FAILED' || error instanceof SyntaxError ||
      /malformed JSON|invalid JSON|JSON (?:parse|at position)|unexpected end of JSON|expected .* in JSON/i.test(message)) return 'malformed';
  return 'provider';
}

// Review once, before generating media. Treat adjacent edits as a transaction:
// a bad anchor, dangling cut or unshootable replacement must leave the draft intact.
export async function reviewScript(input: ReviewInput) {
  const { shots, selectedModel, logline, generate, models } = input;
  const staged = shots.every(s => s.lines !== undefined);
  // Never turn a timed two-person exchange into a single unlabelled line.
  if (shots.some(s => s.lines && (sceneDialogueProblem(s.lines, s.durationSec) || dialogueText(s.lines) !== s.dialogue))) {
    return { status: 'invalid' as const };
  }
  const timing = shots.map(shot => planShotTiming(shot, selectedModel));
  const draft = {
    adaptedTitle: input.adaptedTitle,
    logline,
    overrunShots: shots.filter((s, i) => !s.lines && timing[i].speechSec > timing[i].durationSec).map(s => s.index),
    characters: input.characters.map(({ id, name, role, description, visualPrompt }) => ({ id, name, role, description, visualPrompt })),
    scenes: input.scenes.map(({ id, name, description, visualPrompt }) => ({ id, name, description, visualPrompt })),
    shots: shots.map((shot, i) => shot.lines ? { ...shot, dialogue: undefined } :
      { ...shot, shootSec: timing[i].durationSec, speechSec: timing[i].speechSec }),
  };
  const messages = [
    { role: 'system' as const, content: reviewInstructions(staged) },
    { role: 'user' as const, content: reviewContext(input.userPrompt) + '\n待审分镜\n' + JSON.stringify(draft) },
  ];
  let data: unknown;
  try {
    // Leave space for complete replacement fields on long, timed scenes
    // without adding a second paid review when the first response truncates.
    const budget = staged && shots.length >= 3 ? 16384 : 8192;
    ({ data } = await generate(messages, models, budget));
  } catch (error) {
    return { status: 'unavailable' as const, reason: reviewFailure(error) };
  }
  const parsed = response.safeParse(data);
  if (!parsed.success) return { status: 'invalid' as const };
  const { edits, titleCorrection } = parsed.data;
  if (draft.overrunShots.some(n => !edits.some(e => e.index === n && e.patch.dialogue))) {
    return { status: 'invalid' as const };
  }
  if (!edits.length && !titleCorrection) return { status: 'passed' as const };

  if (titleCorrection) {
    const { claim, index, evidence, replacement } = titleCorrection;
    const original = shots[index - 1];
    // Verify both sides against the unrevised draft. A suggested direction,
    // shot label or newly generated edit cannot supply the missing evidence.
    if (!input.adaptedTitle?.includes(claim) || replacement === input.adaptedTitle ||
        requestedTitle(input.userPrompt, input.adaptedTitle) ||
        !original || original.index !== index ||
        ![original.motionPrompt, original.visualPrompt, original.dialogue].some(text => text.includes(evidence))) {
      return { status: 'invalid' as const };
    }
  }

  const replacements = new Map<number, AdaptedShotSpec>();
  for (const { index, evidence, patch } of edits) {
    const i = index - 1;
    const shot = shots[i];
    if (!shot || shot.index !== index || replacements.has(i) || !hasEvidence(shot, evidence) ||
        !Object.keys(patch).length) return { status: 'invalid' as const };
    const { cutToNext, ...fields } = patch;
    if (shot.lines && (fields.dialogue !== undefined || cutToNext !== undefined)) return { status: 'invalid' as const };
    if (cutToNext && !canConnectShots(shot, shots[i + 1], cutToNext)) return { status: 'invalid' as const };
    const revised = { ...shot, ...fields };
    if (cutToNext === null) delete revised.cutToNext;
    else if (cutToNext) revised.cutToNext = cutToNext;
    if (fields.dialogue !== undefined) {
      const before = timing[i];
      const after = planShotTiming(revised, selectedModel);
      if (before.speechSec <= before.durationSec || after.speechSec > after.durationSec) {
        return { status: 'invalid' as const };
      }
    }
    replacements.set(i, revised);
  }
  for (const [i, shot] of replacements) shots[i] = shot;
  return {
    status: 'revised' as const,
    ...(titleCorrection && { adaptedTitle: titleCorrection.replacement }),
    changes: edits.map(({ index, issue }) => ({ index, issue })),
  };
}
