import { getAllSelectedPresetIds, hasDelimitedPresetSnippet } from '../../shared/node-presets.ts';
import { h3Opening } from '../../shared/h3-opening.ts';
import { storyboardDirections, storyboardPlan } from '../../shared/storyboard-plan.ts';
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
  const combinedPrompt = plan ? storyboardDirections(plan.segments[0], plan.manifest,
    !effectiveNode.data.generateAudio, plan.mode === 'bound' && effectiveNode.data.storyboardMode !== 'independent' ? '' : extra) : (h3Opening(canvas, effectiveNode)?.prefix ?? '') + extra;
  if (effectiveNode.data.providerId !== 'local-minimax-h3' || effectiveNode.data.model !== 'local/minimax-h3-ref2va' ||
      [...upstream.referenceImagePaths, ...upstream.videoClipPaths.map(v => v.path), ...upstream.audioTracks.map(a => a.path)]
        .some(path => path.startsWith('__planned_'))) return { prompt: combinedPrompt, inputs: [] };
  return h3Submission(canvas, effectiveNode, combinedPrompt, upstream, !!plan, plan?.local ? plan.soundtracks : undefined);
}
