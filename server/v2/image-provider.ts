import copy from '../../shared/v2/h3-image-copy.json' with { type: 'json' };
import { randomUUID, randomInt } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ModelDescriptor } from '../../shared/types.ts';
import { h3ImageBinding, h3ImageId, h3ImageSize } from '../../shared/v2/h3-image.ts';
import type { ImageGenerationRequest } from '../providers/image-request.ts';
import { saveLocalMedia } from '../providers/local-media-save.ts';
import { validateProviderMediaInput } from '../media/validate-media.ts';
import { bridgeUrl } from './h3-render.ts';
import { beginRender } from './runpod-activity.ts';
import { settingsStore } from './settings.ts';

export const imageModel: ModelDescriptor = {
  id: h3ImageId, providerId: h3ImageBinding.providerId, providerKind: 'local-video',
  name: 'MiniMax H3 Image (Local)', displayName: 'MiniMax H3 Image (Local)', modality: 'image',
  supportedModes: ['text-to-image', 'image-to-image'], categories: ['TEXT-TO-IMAGE', 'IMAGE-TO-IMAGE', 'LOCAL'],
  costTier: 'budget-10x', priceLabel: '$0', supportsReferenceImages: true, available: true, isDefault: true,
};

const { offline } = copy;

export function prepareLocalH3ImagePrompt(prompt: string, referenceCount = 0) {
  const chinese = /\p{Script=Han}/u.test(prompt);
  const compact = prompt.replace(/\s/gu, '');
  const short = chinese ? compact.length < 65 : compact.length < 200 || prompt.trim().split(/\s+/u).length < 35;
  let text = prompt;
  if (referenceCount) {
    text = prompt.replace(/(?:@image\s*|\bimage\s+|\u56fe\s*)([1-9])(?!\d)/gi, '<Picture $1>');
    if (!text.includes('<Picture 1>')) text = '<Picture 1> ' + text;
  }
  if (!short) return text;
  const description = text.trim().replace(/[.\u3002]$/u, '');
  return (chinese ? copy.zh : copy.en).replace('{prompt}', () => description);
}

export async function generateH3Image(dir: string, req: ImageGenerationRequest) {
  const refs = req.referenceImages ?? [];
  if (!req.prompt.trim() || refs.length > 9) throw new Error('H3 Image requires a prompt and up to nine images.');
  const form = new FormData();
  const references = [];
  for (const [i, ref] of refs.entries()) {
    await validateProviderMediaInput(ref, 'image', { signal: req.signal });
    const file = 'ref' + (i + 1) + (typeof ref === 'string' ? extname(ref).toLowerCase() : '.png');
    form.set(file, typeof ref === 'string' ? await openAsBlob(ref) : new Blob([new Uint8Array(ref)]), file);
    references.push({ kind: 'image', file });
  }
  form.set('references_json', JSON.stringify({ references }));
  form.set('prompt', prepareLocalH3ImagePrompt(req.prompt, refs.length));
  const seed = Number(req.extraParams?.seed);
  form.set('settings', JSON.stringify({ ...h3ImageSize(req.aspectRatio, req.resolution, !!refs.length),
    seed: Number.isSafeInteger(seed) && seed >= 0 ? seed : randomInt(2 ** 31), steps: 6, cfg: 1 }));
  const config = settingsStore(dir).read().localH3;
  const base = new URL('image', bridgeUrl(config)).href;
  const timeout = AbortSignal.timeout(30 * 60_000);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  const send = globalThis.fetch;
  async function request(url: string, init: RequestInit = {}) {
    const response = await send(url, { redirect: 'error', signal, ...init }).catch(error => {
      signal.throwIfAborted();
      throw new Error(offline, { cause: error });
    });
    if (!response.ok) throw new Error(offline + ' HTTP ' + response.status);
    return response;
  }
  const finish = beginRender(dir);
  try {
    const info = await (await request(base, { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) })).json();
    if (info.origin !== new URL(config.comfyUrl).origin || !info.capabilities?.image ||
      (refs.length && !info.capabilities.edit) || !info.model || !info.vae) throw new Error(offline);
    const id = 'canvas-' + randomUUID();
    const url = base + '/' + id;
    await req.beforeDispatch?.();
    let response = await request(url, { method: 'POST', body: form });
    for (;;) {
      const job = await response.json();
      if (job.id !== id || !job.prompt_id) throw new Error('Invalid H3 Image job');
      if (response.status !== 202) {
        if (job.url !== new URL(url).pathname + '/result.png') throw new Error('Invalid H3 Image result URL');
        break;
      }
      await req.onProgress?.('rendering');
      await delay(2000, undefined, { signal });
      response = await request(url);
    }
    const buffer = Buffer.from(await (await request(url + '/result.png')).arrayBuffer());
    if (!buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('Invalid H3 Image PNG');
    return await saveLocalMedia({ modelId: h3ImageId, providerId: imageModel.providerId, estimatedCostUsd: 0,
      imageEdited: !!refs.length, outputs: [{ buffer, mimeType: 'image/png' }] }, req.saveToPath);
  } finally {
    finish();
  }
}
