import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { skillResourcesRoot } from '../paths.ts';
import { MAX_EPISODE_SEC } from '../../shared/adapt-timing.ts';
import { ADAPT_BEAT_STAGES } from '../../shared/remake-types.ts';
import type { AdaptAnalysis, AdaptSuggestion } from '../../shared/remake-types.ts';
import { continuityDirection } from './shot-continuity.ts';

const DEFAULT_SKILL_DIR = path.join(skillResourcesRoot(), 'skills', 'opentv-drama-adaptation');
const stages = ADAPT_BEAT_STAGES.join('|');

export interface CreativeSopBundle {
  skillDir: string;
  skillMarkdown: string;
  breakdownSop: string;
  screenwritingSop: string;
  directorSop: string;
}

function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
}

function readOptionalText(filePath: string): string {
  if (!existsSync(filePath)) return '';
  return stripFrontmatter(readFileSync(filePath, 'utf8'));
}

export function resolveCreativeSopDir(overrideDir?: string): string {
  return overrideDir ? path.resolve(overrideDir) : DEFAULT_SKILL_DIR;
}

/**
 * Loads the shared OpenTV short-drama adaptation SOP from
 * `skills/opentv-drama-adaptation/` so both MCP/canvas Agents and the
 * one-click adaptation backend read the exact same creative instructions.
 */
export function loadCreativeSopBundle(overrideDir?: string): CreativeSopBundle {
  const skillDir = resolveCreativeSopDir(overrideDir);
  const refsDir = path.join(skillDir, 'references');
  return {
    skillDir,
    skillMarkdown: readOptionalText(path.join(skillDir, 'SKILL.md')),
    breakdownSop: readOptionalText(path.join(refsDir, 'breakdown-sop.md')),
    screenwritingSop: readOptionalText(path.join(refsDir, 'screenwriting-sop.md')),
    directorSop: readOptionalText(path.join(refsDir, 'director-sop.md')),
  };
}

export function buildBreakdownSystemPrompt(opts?: { skillDir?: string }): string {
  const sop = loadCreativeSopBundle(opts?.skillDir);
  const sopBody = sop.breakdownSop || sop.skillMarkdown;

  return resolvePromptSlot('opentv.breakdown', { sopBody, stages }).effectivePrompt;
}

export function buildSuggestionsSystemPrompt(opts?: { skillDir?: string }): string {
  const sop = loadCreativeSopBundle(opts?.skillDir);
  const sopExcerpt = [sop.breakdownSop, sop.screenwritingSop].filter(Boolean).join('\n\n') || sop.skillMarkdown;

  return resolvePromptSlot('opentv.suggestions', { sopExcerpt }).effectivePrompt;
}

export interface BuildScreenwritingPromptOptions {
  liveAction: boolean;
  aspectRatio: string;
  targetCharCount: number;
  shotCount: number | 'auto';
  useCustomOnly?: boolean;
  durationGuidance?: string;
  skillDir?: string;
}

export function buildScreenwritingSystemPrompt(opts: BuildScreenwritingPromptOptions): string {
  const sop = loadCreativeSopBundle(opts.skillDir);
  const sharedSop = [sop.screenwritingSop, sop.directorSop].filter(Boolean).join('\n\n') || sop.skillMarkdown;
  return resolvePromptSlot('opentv.screenwriting', {
    sharedSop,
    liveAction: opts.liveAction ? resolvePromptSlot('opentv.screenwriting.live').effectivePrompt + '\n' : '',
    customDirection: opts.useCustomOnly
      ? resolvePromptSlot('opentv.screenwriting.custom').effectivePrompt
      : resolvePromptSlot('opentv.screenwriting.selected').effectivePrompt,
    continuity: continuityDirection(), stage: stages, aspectRatio: opts.aspectRatio, targetCharCount: opts.targetCharCount,
    shotCount: opts.shotCount === 'auto'
      ? resolvePromptSlot('opentv.screenwriting.auto').effectivePrompt
      : resolvePromptSlot('opentv.screenwriting.fixed', { count: opts.shotCount }).effectivePrompt,
    maxSeconds: MAX_EPISODE_SEC,
    durationRule: opts.durationGuidance?.trim() || resolvePromptSlot('opentv.screenwriting.duration').effectivePrompt,
  }).effectivePrompt;
}

export interface BuildDraftUserPayloadInput {
  analysis: AdaptAnalysis;
  selectedSuggestion?: AdaptSuggestion;
  customDirection: string;
  useCustomOnly: boolean;
  targetStyle: string;
  shotCount: number | 'auto';
  aspectRatio: string;
}

/**
 * Builds the structured user payload for `draftScript`, preserving every
 * causality clue from the reference breakdown (including `timeRange` and
 * `keyLine` which carry key contrast dialogue and suspicion hooks).
 */
export function buildDraftUserPayload(input: BuildDraftUserPayloadInput): Record<string, unknown> {
  const { analysis } = input;
  return {
    referenceAnalysis: {
      title: analysis.sourceTitle,
      durationSec: analysis.durationSec,
      selectedRanges: analysis.evidence?.ranges,
      selectionReason: analysis.evidence?.selectionReason,
      adaptationFocus: analysis.evidence?.adaptationFocus,
      logline: analysis.logline,
      viralFormula: analysis.viralFormula,
      characters: analysis.characters,
      relationships: analysis.relationships,
      beats: analysis.beats.map(({ index, timeRange, durationSec, stage, summary, camera, emotion, keyLine }) => ({
        index, durationSec,
        ...(timeRange ? { timeRange } : {}),
        stage,
        summary,
        camera,
        emotion,
        ...(keyLine ? { keyLine } : {}),
      })),
    },
    adaptationIntent: {
      mode: input.useCustomOnly
        ? 'user_custom_redirect'
        : input.customDirection
          ? 'keep_core_causality_with_user_tweaks'
          : 'keep_core_causality_in_new_world',
      causalityRule: input.useCustomOnly
        ? resolvePromptSlot('opentv.intent.custom').effectivePrompt
        : resolvePromptSlot('opentv.intent.selected').effectivePrompt,
    },
    selectedSuggestion: input.selectedSuggestion,
    customDirection: input.customDirection,
    targetStyle: input.targetStyle,
    shotCount: input.shotCount,
    aspectRatio: input.aspectRatio,
  };
}
