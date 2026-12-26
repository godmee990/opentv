import { createHash, randomInt } from 'node:crypto';
import { refLimit, referenceManifest } from '../../shared/storyboard-plan.ts';
import { detectLocalVideoEngine } from '../../shared/local-video-engine.ts';
import type { ProviderConfig } from '../../shared/types.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { computeDimensions, resolveInputMedia, withTimeout, type LocalGenerationResult, type LocalVideoGenerationOptions } from './local-video.ts';

export function h3TakeSeed(provider: string, seed: unknown, key?: string) {
  if (typeof seed === 'number') return seed;
  if (provider !== 'local-minimax-h3') return;
  return key ? createHash('sha256').update(key).digest().readUIntBE(0, 6) : randomInt(2 ** 47);
}

export function usesRef2vaCompanion(provider: ProviderConfig, modelId: string, engine?: string) {
  return provider.kind === 'local-video' && (engine ?? detectLocalVideoEngine(provider)) === 'comfyui' && provider.id === 'local-minimax-h3' &&
    modelId === 'local/minimax-h3-ref2va' && /(?:^|[;\n])\s*ref2va=companion\s*(?:$|[;\n])/.test(provider.notes ?? '');
}

export function localReferenceRequest(provider: ProviderConfig, model: string, mode?: string,
  refs?: LocalVideoGenerationOptions['references'], images = 0) {
  if (mode !== 'reference-to-video' || !usesRef2vaCompanion(provider, model)) return false;
  if (refs?.links.length) throw new Error('Ref2VA requires local files for references.');
  const error = refLimit(images, refs?.videos.length ?? 0, refs?.audio.length ?? 0);
  if (error) throw new Error(error);
  return true;
}

export async function generateRef2va(opts: LocalVideoGenerationOptions & { idempotencyKey?: string; generateAudio?: boolean; lora?: import('../../shared/lora.ts').LoraRender }, request = fetch): Promise<LocalGenerationResult> {
  const endpoint = 'http://127.0.0.1:8199/api/ref2va';
  const probe = await request(endpoint, { redirect: 'error', signal: withTimeout(opts.signal, 10000) })
    .catch(error => { throw new Error('Ref2VA companion unavailable at 127.0.0.1:8199', { cause: error }); });
  if (!probe.ok) throw new Error('Remote ComfyUI Ref2VA unavailable via companion');
  const health = await probe.json();
  if (opts.lora && health.digestReview !== true) throw Error('Update Ref2VA companion for LoRA digest review');
  if (health.origin !== new URL(opts.baseUrl!).origin) throw new Error('Ref2VA companion endpoint mismatch');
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
