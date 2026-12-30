import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { v2Routes } from '../server/v2/routes.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { sequenceImages } from '../shared/v2/director-studio.ts';
import { orderAssets, type ReferenceAsset } from '../shared/v2/lab.ts';

test('reference roles and notes survive reload without changing legacy actor order', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-hub-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const api = v2Routes(dir, async () => assert.fail('Unexpected network request'));
  const roles = ['male', 'female', 'character', 'scene', 'prop', 'other'] as const;
  const items: ReferenceAsset[] = [];
  for (const slotRole of roles) {
    const body = new FormData();
    body.set('slotRole', slotRole);
    body.set('file', new File(['fixture'], slotRole + '.jpg'));
    const res = await api.request('/assets', { method: 'POST', body });
    assert.equal(res.status, 200);
    const asset: ReferenceAsset = await res.json();
    assert.equal(asset.slotRole, slotRole);
    assert.equal(asset.notes, undefined);
    items.push(asset);
  }
  assert.deepEqual(orderAssets([...items].reverse()), items);
  const [male, female, , scene, , other] = items;
  assert.deepEqual(orderAssets([other, female, male]), [male, female, other]);
  assert.deepEqual(sequenceImages([...items].reverse(), scene, 0).slice(0, 3).map(a => a.id),
    [male.id, female.id, scene.id]);
  const put = (id: string, data: unknown) => api.request('/lora-test/assets/' + id,
    { method: 'PUT', body: JSON.stringify(data) });
  for (const [i, item] of items.entries()) {
    const patch = { slotRole: roles[(i + 1) % roles.length], label: 'ref ' + i, notes: 'interior', enabledByDefault: false };
    assert.equal((await put(item.id, patch)).status, 200);
    assert.deepEqual(labStore(dir).assets.get(item.id), { ...item, ...patch });
  }
  for (const patch of [{ slotRole: 'unknown' }, { enabledByDefault: 'false' }, { label: ' ' }, { notes: 3 }]) {
    assert.equal((await put(male.id, patch)).status, 400);
  }
  assert.equal((await put('missing', { label: 'test' })).status, 404);
  assert.equal((await api.request('/assets/' + male.id, { method: 'DELETE' })).status, 200);
  assert.equal(labStore(dir).assets.list().length, 5);
  labStore(dir).upsert({ fileName: 'sample.safetensors' });
  assert.deepEqual(await (await api.request('/actions/library-counts')).json(), { loras: 1, actions: 0 });
});
