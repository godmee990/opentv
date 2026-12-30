import { requiresCompatibleKey } from '../../shared/compatible-provider.ts';
import { isModelAvailable } from '../../shared/model-capabilities.ts';
import type { ModelModality, ProviderConfig } from '../../shared/types.ts';
import { videoUpscaleProtocol } from '../../shared/video-upscale.ts';
import type { ProviderService } from './store.ts';

export function providerNeedsApiKey(provider: ProviderConfig): boolean {
  const required = ['runway', 'atlascloud', 'fal', 'wavespeed', 'imagineart'].includes(provider.kind) ||
    (provider.kind === 'openai-compatible' && requiresCompatibleKey(provider.id, provider.baseUrl));
  return required && !provider.apiKey?.trim();
}

export function isByokProviderReady(provider: ProviderConfig): boolean {
  if (!provider.enabled || provider.kind === 'opendesign-account') return false;
  if (provider.kind === 'local-video') return Boolean(provider.baseUrl?.trim());
  if (provider.kind === 'openai-compatible') {
    return Boolean(provider.baseUrl?.trim()) && !providerNeedsApiKey(provider);
  }
  return !providerNeedsApiKey(provider);
}

export async function compatibleDefault(service: ProviderService, providers: ProviderConfig[], modality: ModelModality, providerId?: string, signal?: AbortSignal) {
  if (modality === 'audio') return;
  const selected = providerId ? providers.find(p => p.id === providerId)
    : providers.find(p => p.kind === 'openai-compatible' && isByokProviderReady(p));
  if (selected?.kind !== 'openai-compatible' || !isByokProviderReady(selected)) return;
  if (!providerId && (selected.id !== 'openrouter' || providers.some(p => p.kind === 'atlascloud' && isByokProviderReady(p))
    || (await service.getAccountStatus()).signedIn)) return;
  const configured = { text: selected.defaultTextModel, image: selected.defaultImageModel, video: selected.defaultVideoModel };
  const model = configured[modality]?.trim();
  if (model) return { providerId: selected.id, model };
  const models = await service.listModels({ providerId: selected.id, modality, signal });
  const available = models.filter(m => m.modality === modality && isModelAvailable(m) && !videoUpscaleProtocol(m.id));
  const preferred = (await service.getConfiguredModelDefaults())?.[modality];
  const picked = available.find(m => m.id === preferred) ?? available[0];
  if (picked) return { providerId: selected.id, model: picked.id };
}
