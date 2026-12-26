import { flFrameCount } from '../../shared/lora.ts';
import { activeCharge } from '../agents/charge.ts';
import { localReferenceRequest } from './local-ref2va.ts';
import { generationStep } from '../generation-tracking.ts';
import { hasReferenceMedia, referenceProtocol } from '../../shared/video-references.ts';
import { NodeValidationError } from '../../shared/node-validation.ts';
import type { ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import { validateProviderMediaInput } from '../media/validate-media.ts';
import type { VideoEditInputs } from '../workflows/execution-provider.ts';
import type { explicitFrameIssue } from '../../shared/video-frames.ts';
import type { BeforeVideoDispatch, VideoQueueStateEvent } from './opendesign.ts';
import type { VideoReceipt } from './media-recovery.ts';

export interface VideoGenerationRequest {
  lora?: import('../../shared/lora.ts').LoraRender;
  videoReview?: import('../../shared/video-upscale.ts').VideoUpscaleReview;
  outscale?: number;
  syncBinding?: string;
  references?: import('../../shared/video-references.ts').VideoReferences;
  referenceReview?: import('../../shared/video-references.ts').ReferenceReview;
  useModelResolution?: boolean;
  useModelDuration?: boolean;
  beforeDispatch?: BeforeVideoDispatch;
  editReplacement?: ReturnType<typeof import('../workflows/video-orders.ts').editReplacement>;
  onDispatchRejected?: () => void;
  onTerminalError?: (error: unknown) => void;
  onQueueState?: (state: VideoQueueStateEvent) => Promise<void> | void;
  requiredProviderId?: string;
  onReceipt?: (receipt: VideoReceipt) => Promise<void>;
  model?: string;
  mode?: string;
  nodeMode?: string;
  videoEditInputs?: VideoEditInputs;
  providerId?: string;
  prompt: string;
  image?: string | Buffer;
  frameIssue?: ReturnType<typeof explicitFrameIssue>;
  lastImage?: string | Buffer;
  referenceImages?: Array<string | Buffer>;
  video?: string | Buffer;
  audio?: string | Buffer;
  duration?: number;
  resolution?: string;
  aspectRatio?: string;
  generateAudio?: boolean;
  extraParams?: Record<string, unknown>;
  saveToPath?: string;
  idempotencyKey?: string;
  queueTicket?: number;
  queueMaxConcurrency?: number;
  queueAbortSignal?: AbortSignal;
  onQueueEntered?: () => void;
  onProgress?: (status: string) => void | Promise<void>;
  onProgressUpdate?: (progress: number, message?: string) => void;
  signal?: AbortSignal;
}

export async function checkFrames(config: string | undefined, model: ModelDescriptor, req: VideoGenerationRequest, target?: ProviderConfig) {
  const { flReview } = await import('./fl-lora.ts');
  const { lora, referenceReview } = req;
  if (!target || !config || !referenceReview || !lora || lora.comparison || req.prompt !== lora.prompt ||
      req.extraParams?.seed !== lora.seed || req.video || req.audio || req.referenceImages?.length || hasReferenceMedia(req.references) ||
      flFrameCount(req.mode) !== referenceReview.images || !!req.image !== (referenceReview.images > 0) || !!req.lastImage !== (referenceReview.images === 2) ||
      referenceReview.binding !== (await flReview(config, model, target, { mode: req.mode, seed: lora.seed, loras: lora.stack })).binding) {
    throw new NodeValidationError('Review the H3 destination, frames and LoRA settings again.');
  }
}

export async function validateVideoRequest(model: ModelDescriptor, provider: ProviderConfig, req: VideoGenerationRequest,
  edit: boolean, currentKey: () => Promise<string | undefined>, currentProviders?: () => Promise<ProviderConfig[]>, config?: string): Promise<BeforeVideoDispatch | undefined> {
  const selfContained = referenceProtocol(model.compatible?.protocol);
  const local = localReferenceRequest(provider, model.id, req.mode, req.references, req.referenceImages?.length);
  const fl = req.referenceReview?.protocol === 'h3-fl2va';
  if (fl) await checkFrames(config, model, req, provider);
  else if (req.lora && (!local || req.referenceReview?.protocol !== 'h3-companion')) throw new NodeValidationError('LoRA requires a reviewed H3 request.');
  if (req.referenceReview?.protocol === 'h3-companion' && !local) {
    throw new NodeValidationError('Review the Ref2VA mode and destination again.');
  }
  const settings = req.lora && { loras: req.lora.stack, seed: req.lora.seed };
  const agentRef = activeCharge.getStore() && model.id === 'local/minimax-h3-ref2va';
  if (!fl && (agentRef || selfContained || req.referenceReview || (!local && hasReferenceMedia(req.references)))) {
    const { checkReferenceReview } = await import('./reference-inputs.ts');
    checkReferenceReview(model, provider, req.referenceImages?.length ?? 0, req.references, req.referenceReview, settings);
  }
  if (!edit) await generationStep('read', async () => {
    if (req.image) await validateProviderMediaInput(req.image, 'image', { signal: req.signal });
    if (req.lastImage) await validateProviderMediaInput(req.lastImage, 'image', { signal: req.signal });
    for (const ref of req.referenceImages ?? []) await validateProviderMediaInput(ref, 'image', { signal: req.signal, selfContained });
    if (local) {
      for (const file of req.references?.videos ?? []) await validateProviderMediaInput(file, 'video', { signal: req.signal });
      for (const file of req.references?.audio ?? []) await validateProviderMediaInput(file, 'audio', { signal: req.signal });
    }
    if (req.video) await validateProviderMediaInput(req.video, 'video', { signal: req.signal });
    if (req.audio) await validateProviderMediaInput(req.audio, 'audio', { signal: req.signal });
  });

  if (!req.referenceReview) return req.beforeDispatch;
  return async (submission, spec) => {
    if (fl || req.referenceReview?.protocol === 'h3-companion') {
      const live = (await currentProviders?.())?.find(p => p.id === provider.id);
      if (!live) throw new NodeValidationError('Review the H3 destination again.');
      const { checkReferenceReview } = await import('./reference-inputs.ts');
      if (fl) await checkFrames(config, model, req, live);
      else checkReferenceReview(model, live, req.referenceImages?.length ?? 0, req.references, req.referenceReview, settings);
    } else if (await currentKey() !== provider.apiKey?.trim()) throw new NodeValidationError('Review the destination again.');
    await req.beforeDispatch?.(submission, spec);
  };
}
