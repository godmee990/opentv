import { randomUUID } from 'node:crypto';
import { h3Binding } from '../shared/h3-routing.ts';
import { activeStack, leadRoles, slotFor, type LoraCatalog, type LoraTestTarget } from '../shared/lora.ts';
import { probeImageBufferDimensions } from './media/image-dimensions.ts';
import type { ProjectStore } from './projects/store.ts';

export async function prepareLoraTest(store: ProjectStore, library: LoraCatalog, form: FormData): Promise<LoraTestTarget> {
  const file = library.files.find(f => f.id === form.get('id') && f.revision === form.get('revision'));
  if (!file || !library.podReady || file.installed !== form.get('installed')) throw Error('Check installation');
  const prompt = form.get('prompt');
  const seed = Number(form.get('seed'));
  const strength = Number(form.get('strength'));
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 10000 || !form.get('seed') ||
      !Number.isSafeInteger(seed) || seed < 0 || !form.get('strength')) throw Error('Invalid settings');
  const loras = activeStack([{ ...slotFor(file), strength, insert: form.get('insert') === 'true' }]);
  const images = [];
  for (const role of leadRoles) {
    const image = form.get(role);
    if (!image) continue;
    if (!(image instanceof File) || image.size > 20 * 1024 * 1024 || form.getAll(role).length !== 1) throw Error('Invalid image');
    const buffer = Buffer.from(await image.arrayBuffer());
    const ext = buffer[0] === 0x89 ? 'png' : buffer[0] === 0xff ? 'jpg' : buffer.toString('ascii', 0, 4) === 'RIFF' ? 'webp' : '';
    if (!ext || !probeImageBufferDimensions(buffer)) throw Error('Invalid image');
    images.push({ filename: role + '.' + ext, buffer });
  }
  const { project, canvas } = await store.createProject({
    id: 'lora-test-' + randomUUID(), name: 'LoRA · H3', tags: ['lora-test'], aspectRatio: '16:9',
  });
  const inputAssets = [];
  for (const image of images) {
    inputAssets.push(await store.saveAssetBuffer(project.id, { ...image, kind: 'image', role: 'reference', source: 'uploaded' }));
  }
  const keys = inputAssets.map(asset => 'asset:' + asset.id);
  const created = await store.addNode(project.id, canvas.id, { type: 'video', data: {
    ...h3Binding({ hasReferenceImages: !!images.length }), prompt, seed, loras, inputAssets,
    h3ReferenceRoles: Object.fromEntries(keys.map(key => [key, 'character'])), h3ImageOrder: keys,
    durationSec: 3, aspectRatio: '16:9', resolution: '480p', videoTreatment: 'normal', batchCount: 1, generateAudio: false,
  } });
  return { project: project.id, canvas: canvas.id, node: created.node.id, revision: created.canvas.revision! };
}
