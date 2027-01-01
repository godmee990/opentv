import { imageModel } from './image-provider.ts';
import { beginRender } from './runpod-activity.ts';
import { randomInt, randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ProjectStore } from '../projects/store.ts';
import type { CanvasDocument, ProjectMetadata, CanvasNode, CanvasNodeData, ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import type { VideoGenerationRequest } from '../providers/video-request.ts';
import type { CatalogQuery } from '../providers/catalog-query.ts';
import { saveLocalMedia } from '../providers/local-media-save.ts';
import { bridge, bridgeUrl, h3Request } from './h3-render.ts';
import { settingsStore } from './settings.ts';
import { canvasVideoBinding, videoBinding, providerId, ref, fl } from './video-binding.ts';

const models: ModelDescriptor[] = [ref, fl].map(id => {
  const name = 'Local MiniMax H3 · ' + (id === ref ? 'Ref2VA' : 'FL2VA');
  return {
    id, providerId, name, displayName: name, providerKind: 'local-video', modality: 'video',
    supportedModes: id === ref ? ['text-to-video', 'reference-to-video', 'image-to-video'] : ['image-to-video'],
    categories: id === ref ? ['TEXT-TO-VIDEO', 'REFERENCE-TO-VIDEO', 'LOCAL'] : ['IMAGE-TO-VIDEO', 'LOCAL'],
    available: true, isDefault: id === ref, supportsReferenceImages: id === ref, costTier: 'budget-10x',
  };
});

export class H3Video {
  private settings: ReturnType<typeof settingsStore>;
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    this.settings = settingsStore(dir);
  }

  get provider(): ProviderConfig {
    return { id: providerId, name: 'Local MiniMax H3', kind: 'local-video', enabled: true,
      baseUrl: this.settings.read().localH3.bridgeUrl, defaultVideoModel: ref, defaultImageModel: imageModel.id };
  }

  catalog(rows: ModelDescriptor[], opts: CatalogQuery = {}) {
    const filtered = rows.filter(m => m.modality !== 'video' && m.id !== imageModel.id);
    if (opts.providerId && opts.providerId !== providerId) return filtered;
    return [imageModel, ...models, ...filtered];
  }

  defaultModel(model?: string) { return model === fl ? fl : ref; }

  binding(model?: string, mode?: string) {
    return videoBinding(model, mode);
  }

  normalize(data: Partial<CanvasNodeData>) {
    Object.assign(data, this.binding(data.model, data.mode));
  }

  resolve(model?: string, mode?: string) {
    const binding = this.binding(model, mode);
    return { model: models.find(m => m.id === binding.model)!, provider: this.provider };
  }

  async run(store: ProjectStore, project: ProjectMetadata, canvas: CanvasDocument, node: CanvasNode,
    inputs: { referenceImagePaths: string[]; missingImageInput: boolean; directFirstFramePath?: string; promptParts: string[] },
    compose: (parts: string[]) => Promise<string>, beforeDispatch: () => Promise<void>, signal: AbortSignal) {
    if (inputs.missingImageInput) throw new Error('Missing H3 input image');
    const data = node.data;
    const prompt = await compose(inputs.promptParts);
    const refs = inputs.referenceImagePaths;
    const { model: selected } = canvasVideoBinding(node, canvas.edges);
    const image = selected === fl ? inputs.directFirstFramePath ?? refs[0] : undefined;
    const result = await this.generate({ prompt, image, referenceImages: refs, model: selected,
      duration: data.durationSec, aspectRatio: data.aspectRatio || project.aspectRatio,
      resolution: data.resolution, extraParams: { seed: data.seed }, beforeDispatch, signal });
    signal.throwIfAborted();
    const { modelId: model, durationSec, resolution } = result;
    const asset = await store.saveAssetBuffer(project.id, {
      buffer: result.outputs[0].buffer, filename: randomUUID() + '.mp4', kind: 'video', category: 'video',
      role: 'clip', mimeType: 'video/mp4', canvasId: canvas.id, nodeId: node.id, model, prompt, source: 'generated',
    });
    return { model, durationSec, resolution, asset, prompt };
  }

  async generate(req: VideoGenerationRequest) {
    const finish = beginRender(this.dir);
    return this.render(req).finally(finish);
  }

  private async render(req: VideoGenerationRequest) {
    const config = this.settings.read().localH3;
    const defaults = config.defaults;
    const images = [...new Set([req.image, ...req.referenceImages ?? [], req.lastImage].filter(x => x !== undefined))];
    const mode = req.model === fl || (req.model !== ref && req.image && images.length === 1) ? 'fl2va' : 'ref2va';
    if (mode === 'fl2va' && images.length !== 1) throw new Error('FL2VA requires one first-frame image');
    if (!req.prompt.trim() || images.length > 9 || req.video || req.audio) throw new Error('H3 requires a prompt and up to nine images');
    const [w, h] = (req.aspectRatio || '').split(':').map(Number);
    const portrait = w && h ? w < h : defaults.width < defaults.height;
    const [short, long] = [defaults.width, defaults.height].sort((a, b) => a - b);
    const size = /^(\d+)x(\d+)$/.exec(req.resolution ?? '');
    const width = size ? Number(size[1]) : portrait ? short : long;
    const height = size ? Number(size[2]) : portrait ? long : short;
    const duration = req.duration ?? defaults.durationSec;
    const seed = Number(req.extraParams?.seed ?? defaults.seed);
    const form = new FormData();
    form.set('mode', mode);
    form.set('prompt_provider', 'none');
    form.set('prompt', req.prompt);
    form.set('loras', '[]');
    form.set('settings', JSON.stringify({ width, height, duration, seed: seed >= 0 ? seed : randomInt(2 ** 31) }));
    const references = [];
    for (const [index, image] of images.entries()) {
      const ext = typeof image === 'string' ? extname(image).toLowerCase() : '.png';
      if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) throw new Error('Unsupported H3 reference image');
      const file = 'ref-' + index + ext;
      form.set(file, typeof image === 'string' ? await openAsBlob(image) : new Blob([new Uint8Array(image)]), file);
      references.push({ kind: 'image', file });
    }
    form.set('references_json', JSON.stringify({ references }));
    const send = globalThis.fetch;
    const info = await bridge(config, send);
    if (!info.capabilities?.[mode]) throw new Error('H3 bridge does not support ' + mode);
    const id = 'canvas-' + randomUUID();
    const url = bridgeUrl(config) + '/' + id;
    const timeout = AbortSignal.timeout(30 * 60_000);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    const options = { redirect: 'error' as const, signal };
    await req.beforeDispatch?.();
    let response = await h3Request(send, url, { ...options, method: 'POST', body: form });
    for (;;) {
      if (!response.ok) throw new Error('H3 bridge HTTP ' + response.status);
      const job = await response.json();
      if (job.id !== id || !job.prompt_id) throw new Error('Invalid H3 job');
      if (response.status !== 202) {
        if (job.url !== new URL(url).pathname + '/result.mp4') throw new Error('Invalid H3 result URL');
        break;
      }
      await req.onProgress?.('rendering');
      await delay(2000, undefined, { signal });
      response = await h3Request(send, url, options);
    }
    const result = await h3Request(send, url + '/result.mp4', options);
    const buffer = Buffer.from(await result.arrayBuffer());
    if (!result.ok || buffer.toString('ascii', 4, 8) !== 'ftyp') throw new Error('Invalid H3 result');
    const media = await saveLocalMedia({ providerId, modelId: mode === 'fl2va' ? fl : ref, estimatedCostUsd: 0,
      outputs: [{ buffer, mimeType: 'video/mp4' }] }, req.saveToPath);
    return { ...media, resolution: width + 'x' + height, durationSec: duration };
  }
}
