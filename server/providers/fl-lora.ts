import { createHash } from 'node:crypto';
import { activeStack, flFrameCount, flTurbo, type LoraRender, type LoraSlot } from '../../shared/lora.ts';
import type { ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import type { ReferenceReview } from '../../shared/video-references.ts';
import { NodeValidationError } from '../../shared/node-validation.ts';
import { binding, getPod } from '../lora-pod.ts';
import { catalog, checkStack } from '../lora-library.ts';

export async function flReview(config: string, model: ModelDescriptor, provider: ProviderConfig,
  data: { mode?: string; seed?: number; loras?: LoraSlot[] }, root?: string): Promise<ReferenceReview> {
  const images = flFrameCount(data.mode);
  const stack = activeStack(data.loras);
  if (model.id !== 'local/minimax-h3-fl2va' || model.providerId !== provider.id || provider.id !== 'local-minimax-h3' ||
      images < 0 || !stack.length || !Number.isSafeInteger(data.seed) || data.seed! < 0) {
    throw new NodeValidationError('Review the H3 frames, seed and LoRA settings.');
  }
  const pod = await getPod(config, [provider], root);
  checkStack(catalog(pod.projectsRoot, binding(pod)).files, stack);
  const identity = [binding(pod), pod.projectsRoot, provider.baseUrl, provider.notes, model.id, images, stack, data.seed];
  return { protocol: 'h3-fl2va', channel: provider.name, host: new URL(provider.baseUrl!).host,
    images, videos: 0, audio: 0, binding: createHash('sha256').update(JSON.stringify(identity)).digest('hex') };
}

type Node = { class_type: string; inputs: Record<string, unknown> };

export function bindFlLoras(workflow: Record<string, unknown>, render: LoraRender, first?: string, last?: string) {
  const graph = workflow as Record<string, Node>;
  const nodes = Object.entries(graph);
  const invalid = (): never => { throw Error('Expected the RunPod H3 FL2VA workflow with locked Turbo.'); };
  function one(type: string) {
    const found = nodes.filter(([, node]) => node.class_type === type);
    if (found.length !== 1) invalid();
    return found[0];
  }
  function link(input: unknown, id: string, port = 0) {
    if (!Array.isArray(input) || input.length !== 2 || input[0] !== id || input[1] !== port) invalid();
  }
  const allowed = new Set(['UNETLoader', 'LoraLoaderModelOnly', 'MiniMaxH3SigmaShift', 'BasicGuider', 'BasicScheduler',
    'RandomNoise', 'MiniMaxH3ImageToVideo', 'SamplerCustomAdvanced', 'VAEDecode', 'VHS_VideoCombine',
    'VAELoader', 'CLIPLoader', 'VAEDecodeAudio', 'KSamplerSelect', 'LoadImage']);
  if (nodes.some(([, n]) => !allowed.has(n?.class_type) || !n.inputs)) invalid();
  const [unet, base] = one('UNETLoader');
  const [turbo, loader] = one('LoraLoaderModelOnly');
  const [shift, sigma] = one('MiniMaxH3SigmaShift');
  const [guide, guider] = one('BasicGuider');
  const [schedule, scheduler] = one('BasicScheduler');
  const [noise, random] = one('RandomNoise');
  const [source, video] = one('MiniMaxH3ImageToVideo');
  const [sampler, sample] = one('SamplerCustomAdvanced');
  const [decode, decoder] = one('VAEDecode');
  const [, output] = one('VHS_VideoCombine');
  if (base.inputs.unet_name !== 'minimax_h3_fl2va_pruned_int8_convrot.safetensors' ||
      loader.inputs.lora_name !== flTurbo || loader.inputs.strength_model !== 1 ||
      nodes.some(([, n]) => n !== loader && 'lora_name' in n.inputs) ||
      video.inputs.prompt !== render.prompt || random.inputs.noise_seed !== render.seed) invalid();
  link(loader.inputs.model, unet);
  link(sigma.inputs.model, turbo);
  link(guider.inputs.model, shift);
  link(scheduler.inputs.model, shift);
  link(guider.inputs.conditioning, source);
  link(sample.inputs.latent_image, source, 1);
  link(sample.inputs.noise, noise);
  link(sample.inputs.guider, guide);
  link(sample.inputs.sigmas, schedule);
  link(decoder.inputs.samples, sampler);
  link(output.inputs.images, decode);
  const frames = [first, last].filter(Boolean);
  if (nodes.filter(([, n]) => n.class_type === 'LoadImage').length !== frames.length ||
      new Set(frames).size !== frames.length) invalid();
  for (const [key, file] of [['first_frame', first], ['last_frame', last]] as const) {
    const edge = video.inputs[key];
    if (!file && edge === undefined) continue;
    if (!file || !Array.isArray(edge) || edge.length !== 2 || edge[1] !== 0 || graph[edge[0]]?.class_type !== 'LoadImage' ||
        graph[edge[0]].inputs.image !== file) invalid();
  }
  let id = 1;
  for (const slot of activeStack(render.stack)) {
    while (Object.hasOwn(graph, id)) id++;
    graph[id] = { class_type: 'LoraLoaderModelOnly', inputs: {
      model: loader.inputs.model, lora_name: slot.name, strength_model: slot.strength,
    } };
    loader.inputs.model = [String(id++), 0];
  }
}
