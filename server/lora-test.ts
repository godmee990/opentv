import { database } from './lora-library.ts';
import { randomUUID } from 'node:crypto';
import { h3Binding } from '../shared/h3-routing.ts';
import { activeStack, leadRoles, loraPrompt, slotFor, testPrompt, validTestPrompt, type LoraCatalog, type LoraTestTarget } from '../shared/lora.ts';
import { probeImageBufferDimensions } from './media/image-dimensions.ts';
import type { ProjectStore } from './projects/store.ts';

export async function readLeadImage(image: FormDataEntryValue | null) {
  if (!(image instanceof File) || !image.size || image.size > 20 * 1024 * 1024) throw Error('Invalid image');
  const buffer = Buffer.from(await image.arrayBuffer());
  const ext = buffer[0] === 0x89 ? 'png' : buffer[0] === 0xff ? 'jpg'
    : buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : '';
  if (!ext || !probeImageBufferDimensions(buffer)) throw Error('Invalid image');
  return { buffer, ext, name: image.name.slice(0, 255) };
}

export async function prepareLoraTest(store: ProjectStore, library: LoraCatalog, form: FormData): Promise<LoraTestTarget> {
  const file = library.files.find(f => f.id === form.get('id') && f.revision === form.get('revision'));
  if (!file || !library.podReady || file.installed !== form.get('installed')) throw Error('Check installation');
  const text = form.get('prompt');
  const seed = Number(form.get('seed'));
  const strength = Number(form.get('strength'));
  if (typeof text !== 'string' || !text.trim() || text.length > 10000 || !form.get('seed') ||
      !Number.isSafeInteger(seed) || seed < 0 || !form.get('strength')) throw Error('Invalid settings');
  const loras = activeStack([{ ...slotFor(file), strength, insert: form.get('insert') === 'true' }]);
  const images = [];
  for (const role of leadRoles) {
    const image = form.get(role);
    if (!image) continue;
    if (form.getAll(role).length !== 1) throw Error('Invalid image');
    const { buffer, ext } = await readLeadImage(image);
    images.push({ role, filename: role + '.' + ext, buffer });
  }
  const prompt = testPrompt(text, images.map(image => image.role));
  if (!validTestPrompt(loraPrompt(prompt, loras), images.length)) throw Error('Missing reference');
  const { project, canvas } = await store.createProject({
    id: 'lora-test-' + randomUUID(), name: 'LoRA · H3', tags: ['lora-test'], aspectRatio: '16:9',
  });
  const inputAssets = [];
  for (const { filename, buffer } of images) {
    inputAssets.push(await store.saveAssetBuffer(project.id, { filename, buffer, kind: 'image', role: 'reference', source: 'uploaded' }));
  }
  const keys = inputAssets.map(asset => 'asset:' + asset.id);
  const created = await store.addNode(project.id, canvas.id, { type: 'video', data: {
    ...h3Binding({ hasReferenceImages: !!images.length }), prompt, seed, loras, inputAssets,
    h3ReferenceRoles: Object.fromEntries(keys.map(key => [key, 'character'])), h3ImageOrder: keys,
    durationSec: 3, aspectRatio: '16:9', resolution: '480p', videoTreatment: 'normal', batchCount: 1, generateAudio: false,
  } });
  const editable = images.reduce((value, { role }, index) =>
    value.replaceAll('<Picture ' + (index + 1) + '>', '@[' + role + ']'), text);
  database(store.projectsRoot, db => db.prepare('INSERT INTO quick_inputs VALUES(?,?,?)')
    .run(project.id, editable, Number(loras[0].insert)));
  return { project: project.id, canvas: canvas.id, node: created.node.id, revision: created.canvas.revision! };
}
