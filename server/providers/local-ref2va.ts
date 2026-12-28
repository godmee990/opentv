import { createHash, randomInt } from 'node:crypto';
import { refLimit, referenceManifest } from '../../shared/storyboard-plan.ts';
import { detectLocalVideoEngine, parseLocalVideoNotes } from '../../shared/local-video-engine.ts';
import type { Ref2vaStatus } from '../../shared/lora.ts';
import type { ProviderConfig } from '../../shared/types.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { computeDimensions, resolveInputMedia, withTimeout, type LocalGenerationResult, type LocalVideoGenerationOptions } from './local-video.ts';

export function h3TakeSeed(provider: string, seed: unknown, key?: string) {
  if (typeof seed === 'number') return seed;
  if (provider !== 'local-minimax-h3') return;
  return key ? createHash('sha256').update(key).digest().readUIntBE(0, 6) : randomInt(2 ** 47);
}

export function runPodId(baseUrl?: string) {
  return baseUrl?.match(/^https:\/\/([a-z0-9]+)-8188\.proxy\.runpod\.net\/?$/)?.[1];
}

export function reconnectH3(previous: ProviderConfig | undefined, next: ProviderConfig) {
  if (!previous || previous.id !== 'local-minimax-h3' || previous.kind !== 'local-video' ||
      detectLocalVideoEngine(previous) !== 'comfyui' || next.notes !== 'engine=comfyui') return;
  const compatible = previous.baseUrl === next.baseUrl || (runPodId(previous.baseUrl) && runPodId(next.baseUrl));
  const extras = previous.notes?.split(/[;\n]/).map(part => part.trim()).filter(part =>
    part && !/^engine\s*=/i.test(part) && (compatible || !/^ref2va\s*=/i.test(part)));
  next.notes = [next.notes, ...extras ?? []].join('; ');
  next.defaultVideoModel = previous.defaultVideoModel ?? next.defaultVideoModel;
  next.defaultImageModel = previous.defaultImageModel ?? next.defaultImageModel;
}

export function usesRef2vaCompanion(provider: ProviderConfig, modelId: string, engine?: string) {
  return provider.kind === 'local-video' && (engine ?? detectLocalVideoEngine(provider)) === 'comfyui' && provider.id === 'local-minimax-h3' &&
    modelId === 'local/minimax-h3-ref2va' && parseLocalVideoNotes(provider.notes).ref2va === 'companion' &&
    /(?:^|[;\n])\s*ref2va=companion\s*(?:$|[;\n])/.test(provider.notes ?? '');
}

export function localReferenceRequest(provider: ProviderConfig, model: string, mode?: string,
  refs?: LocalVideoGenerationOptions['references'], images = 0) {
  if (mode !== 'reference-to-video' || !usesRef2vaCompanion(provider, model)) return false;
  if (refs?.links.length) throw new Error('Ref2VA requires local files for references.');
  const error = refLimit(images, refs?.videos.length ?? 0, refs?.audio.length ?? 0);
  if (error) throw new Error(error);
  return true;
}

const endpoint = 'http://127.0.0.1:8199/api/ref2va';

export async function probeRef2va(baseUrl: string | undefined, lora: boolean, request = fetch, signal?: AbortSignal): Promise<Ref2vaStatus> {
  const url = URL.parse(baseUrl ?? '');
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return 'configure';
  try {
    const response = await request(endpoint, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: withTimeout(signal, 6000) });
    if (response.status !== 200) {
      await response.body?.cancel();
      return response.status === 502 ? 'referencePack' : 'unreachable';
    }
    const { readBoundedResponse } = await import('../projects/prism-templates.ts');
    const health = JSON.parse((await readBoundedResponse(response, 4096)).toString());
    if (health?.origin !== url.origin) return 'originMismatch';
    if (health.ref2va === false) return 'referencePack';
    if (lora && health.digestReview !== true) return 'digestReview';
    return 'ready';
  } catch {
    return 'unreachable';
  }
}

export async function ref2vaStatus(provider?: ProviderConfig): Promise<Ref2vaStatus> {
  if (!provider?.enabled || !usesRef2vaCompanion(provider, 'local/minimax-h3-ref2va')) return 'configure';
  return probeRef2va(provider.baseUrl, true);
}

export async function generateRef2va(opts: LocalVideoGenerationOptions & { idempotencyKey?: string; generateAudio?: boolean }, request = fetch): Promise<LocalGenerationResult> {
  const status = await probeRef2va(opts.baseUrl, !!opts.lora, request, opts.signal);
  if (status === 'digestReview') throw Error('Update Ref2VA companion for LoRA digest review');
  if (status === 'originMismatch') throw Error('Ref2VA companion endpoint mismatch');
  if (status !== 'ready') throw Error('Ref2VA companion unavailable at 127.0.0.1:8199');
  const settings = { ...computeDimensions(opts.aspectRatio, opts.resolution, 32), duration: opts.duration ?? 5, seed: opts.seed,
    ...(opts.generateAudio === false && { silent: true }) };
  const hash = createHash('sha256').update(JSON.stringify([opts.baseUrl, opts.idempotencyKey, opts.prompt, settings]));
  const form = new FormData();
  if (opts.lora) {
    const { stack, comparison, seed, prompt } = opts.lora;
    if (seed !== opts.seed || prompt !== opts.prompt) throw Error('LoRA settings changed');
    hash.update(JSON.stringify(opts.lora));
    form.set('loras', JSON.stringify(comparison?.arm === 'A' ? [] : stack.map(
      ({ name, strength, sha256, id, revision }) => ({ name, strength, sha256, id, revision }))));
  }
  form.set('prompt', opts.prompt);
  form.set('settings', JSON.stringify(settings));
  const refs = opts.references;
  const images = opts.referenceImages?.length ? opts.referenceImages : opts.image ? [opts.image] : [];
  const manifest = referenceManifest<string | Buffer>(images, refs?.videos ?? [], refs?.audio ?? [], refs?.soundtracks);
  const limit = refLimit(images.length, refs?.videos.length ?? 0, refs?.audio.length ?? 0);
  if (!manifest.length || limit || refs?.links.length) throw new Error(limit || 'Ref2VA requires local reference media.');
  const references: Array<{ kind: 'image' | 'audio' | 'video'; file: string; use_soundtrack?: boolean }> = [];
  for (const item of manifest) {
    const { kind, input } = item;
    if (typeof input === 'string' && /^(https?:|blob:|data:)/i.test(input.trim())) throw new Error('Ref2VA requires local files.');
    const { buffer, mimeType, filename } = await resolveInputMedia(input, 'image.png', opts.signal);
    const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
    const formats = { image: /^(?:png|jpe?g|webp)$/, video: /^(?:mp4|mov|webm|mkv)$/, audio: /^(?:wav|mp3|flac|m4a|ogg)$/ };
    if (!formats[kind].test(ext.slice(1)) || !mimeType.startsWith(kind + '/')) throw new Error('Unsupported Ref2VA ' + kind + ' format.');
    const file = 'ref-' + references.length + ext;
    const ref = { kind, file, ...(item.kind === 'video' && { use_soundtrack: !!item.soundtrack }) };
    hash.update(JSON.stringify(ref)).update(createHash('sha256').update(buffer).digest());
    form.set(file, new Blob([new Uint8Array(buffer)], { type: mimeType }), file);
    references.push(ref);
  }
  form.set('references_json', JSON.stringify({ references }));
  const id = 'desktop-' + hash.digest('hex').slice(0, 40);
  const url = endpoint + '/' + id;
  await opts.beforeDispatch?.();
  const signal = withTimeout(opts.signal, 7200000);
  let submit = true;
  while (true) {
    const response = await request(url, { signal, redirect: 'error', ...(submit ? { method: 'POST', body: form } : {}) });
    const result = await response.json();
    if (response.status === 200 && result.id === id && result.prompt_id) {
      const media = await request(url + '/result.mp4', { signal, redirect: 'error' });
      if (media.status !== 200 || media.headers.get('content-type') !== 'video/mp4') throw new Error('Invalid Ref2VA result for ' + id);
      return { predictionId: result.prompt_id, outputs: [{ buffer: Buffer.from(await media.arrayBuffer()), mimeType: 'video/mp4' }] };
    }
    if (response.status === 202) submit = false;
    else if (response.status !== 409 || !result.error?.startsWith('Shot busy')) {
      throw new Error('Ref2VA ' + id + ': ' + (result.error || response.status));
    }
    await opts.onProgress?.('Ref2VA ' + id);
    await delay(5000, undefined, { signal });
  }
}
