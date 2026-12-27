import { createHash } from 'node:crypto';
import { NodeValidationError } from '../../shared/node-validation.ts';
import { storyboardInput } from '../../shared/independent-storyboard.ts';
import { h3Settings } from '../director-center.ts';
import { loraPrompt, type LoraSlot } from '../../shared/lora.ts';
import { getAllSelectedPresetIds, hasDelimitedPresetSnippet } from '../../shared/node-presets.ts';
import { h3Opening } from '../../shared/h3-opening.ts';
import { sensitiveFraming, storyboardDirections, storyboardPlan } from '../../shared/storyboard-plan.ts';
import type { CanvasDocument, CanvasNode, MaterialPreset } from '../../shared/types.ts';
import type { ProjectStore } from '../projects/store.ts';
import { h3Submission, type SubmissionInputs } from './h3-submission.ts';

async function resolvePresetSnippets(store: ProjectStore, node: CanvasNode): Promise<string[]> {
  const ids = getAllSelectedPresetIds(node.data.presets);
  if (ids.length === 0) return [];
  const materials = await store.listMaterials();
  const byId = new Map<string, MaterialPreset>(materials.map((m) => [m.id, m]));
  return ids
    .map((id) => byId.get(id)?.promptSnippet)
    .filter((s): s is string => Boolean(s));
}

async function composePrompt(
  store: ProjectStore,
  node: CanvasNode,
  upstreamPromptParts: string[],
): Promise<string> {
  // Visual style/palette/composition/camera presets must never pollute audio dialogue/SFX prompts.
  const presetSnippets =
    node.type === 'audio' ? [] : await resolvePresetSnippets(store, node);
  const existingBlocks = [node.data.prompt?.trim(), ...upstreamPromptParts].filter(
    (p): p is string => Boolean(p && p.length > 0),
  );
  const missingPresetSnippets = presetSnippets.filter((snippet, index) => {
    const trimmed = snippet.trim();
    if (!trimmed) return false;
    const protectedSnippets = presetSnippets
      .filter((_, otherIndex) => otherIndex !== index)
      .map((other) => other.trim())
      .filter(Boolean);
    return !existingBlocks.some((block) => hasDelimitedPresetSnippet(block, trimmed, protectedSnippets));
  });
  return [...existingBlocks, ...missingPresetSnippets].join('\n\n');
}

export async function submissionPrompt(store: ProjectStore, canvas: CanvasDocument, effectiveNode: CanvasNode,
  upstream: SubmissionInputs) {
  const plan = storyboardPlan(canvas, effectiveNode);
  const extra = await composePrompt(store, effectiveNode, upstream.promptParts);
  const ref = effectiveNode.data.providerId === 'local-minimax-h3' && effectiveNode.data.model === 'local/minimax-h3-ref2va' &&
    ![...upstream.referenceImagePaths, ...upstream.videoClipPaths.map(v => v.path), ...upstream.audioTracks.map(a => a.path)]
      .some(path => path.startsWith('__planned_'));
  const compile = (prompt: string) => ref
    ? h3Submission(canvas, effectiveNode, prompt, upstream, !!plan, plan?.local ? plan.soundtracks : undefined)
    : { prompt, inputs: [] };
  if (!plan) return { ...compile((h3Opening(canvas, effectiveNode)?.prefix ?? '') + extra), story: undefined };
  const note = plan.mode === 'bound' && effectiveNode.data.storyboardMode !== 'independent' ? '' : extra;
  const silent = !effectiveNode.data.generateAudio;
  const first = storyboardDirections(plan.segments[0], plan.manifest, silent, note);
  if (!plan.local) return { ...compile(first), story: undefined };
  const settings = () => storyboardInput(canvas, effectiveNode, plan, h3Settings(store.hosted ? '' : store.projectsRoot).profiles);
  const input = settings();
  const snapshot = JSON.stringify(input);
  const verify = (approved?: string) => {
    if ((approved && createHash('sha256').update(snapshot).digest('hex') !== approved) ||
      (!store.hosted && snapshot !== JSON.stringify(settings()))) {
      throw new NodeValidationError('Storyboard settings changed. Review the request again.');
    }
  };
  const render = (route: 'normal' | 'sensitive' | 'auto', stack: LoraSlot[], suffix = '') =>
    plan.segments.map(part => {
      const text = storyboardDirections(part, plan.manifest, silent, note, route === 'auto' ? undefined : input[route]);
      return loraPrompt(compile(text).prompt + suffix, stack) + (route === 'sensitive' ? '\n' + sensitiveFraming : '');
    });
  const prompt = input.treatment === 'auto' ? first :
    storyboardDirections(plan.segments[0], plan.manifest, silent, note, input[input.treatment]);
  return { ...compile(prompt), story: { render, input, verify,
    evidence: JSON.stringify([input, storyboardDirections(plan.segments[0], plan.manifest, silent, effectiveNode.data.prompt?.trim())]) } };
}
