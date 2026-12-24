import { sensitiveFraming } from '../shared/storyboard-plan.ts';
import { NodeValidationError } from '../shared/node-validation.ts';
import type { CanvasNode } from '../shared/types.ts';
import { requireDecision, type CreativeWriter } from './creative-decision.ts';

export async function videoGenerationPrompt(
  writer: CreativeWriter, prompt: string, mode: string | undefined, node: CanvasNode,
  nodes: CanvasNode[], referenceImages: number, signal?: AbortSignal,
  onDecision?: (route: 'general' | 'sensitive') => void,
) {
  const treatment = node.data.videoTreatment === undefined ? 'auto' : node.data.videoTreatment;
  if (treatment !== 'auto' && treatment !== 'normal' && treatment !== 'sensitive') {
    throw new NodeValidationError('Invalid video treatment.');
  }
  if (mode === 'lipsync' || mode === 'upscale') return prompt;
  const base = prompt || (mode === 'text-to-video' ? '' : 'smooth cinematic camera movement, natural atmospheric motion');
  const route = treatment === 'auto'
    ? await requireDecision(writer, JSON.stringify({
      prompt, mode, negativePrompt: node.data.negativePrompt, referenceImages,
      scenes: nodes.flatMap(n => n.data.scriptShots ?? []).filter(s => s.videoNodeId === node.id)
        .map(s => ({ scene: s.scene, dialogue: s.dialogue })),
    }), signal, message => new NodeValidationError(message))
    : treatment;
  if (treatment === 'auto') onDecision?.(route === 'sensitive' ? 'sensitive' : 'general');
  return route === 'sensitive'
    ? base + '\n' + sensitiveFraming
    : base;
}
