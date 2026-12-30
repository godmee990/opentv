import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ProviderService } from '../server/providers/store.ts';

test('OpenRouter binds blank node models to available models and respects configured defaults', async t => {
  const root = await mkdtemp(join(tmpdir(), 'router-default-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = new ProviderService(join(root, 'config.json'));
  const image = 'google/gemini-2.5-flash-image';
  const second = 'google/gemini-3-pro-image-preview';
  const text = 'openai/gpt-4o';
  const video = 'bytedance/seedance-2.0';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    { id: text, modality: 'text' }, { id: image, modality: 'image' },
    { id: second, modality: 'image' }, { id: video, modality: 'video' },
  ] }));
  const providerId = 'openrouter';
  await service.upsertProvider({ id: providerId, enabled: true, apiKey: 'offline' });
  for (const model of ['', undefined, '   ']) {
    assert.equal((await service.resolveModel(model, 'image', providerId)).model.id, image);
    assert.deepEqual(await service.resolveNodeModelBinding({ nodeType: 'image', providerId, model }), { providerId, model: image });
  }
  assert.equal((await service.resolveModel('', 'image')).model.id, image);
  assert.equal((await service.resolveModel(' ', 'text', providerId)).model.id, text);
  assert.equal((await service.resolveModel('', 'video', providerId)).model.id, video);
  await service.upsertProvider({ id: providerId, defaultImageModel: second });
  assert.equal((await service.resolveModel('', 'image', providerId)).model.id, second);
  await assert.rejects(service.resolveModel('nonexistent/foo', 'image', providerId), /does not support image model/);
});
