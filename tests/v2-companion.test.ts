import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const companion = 'E:/OpenTV-Exports/mixed-dec24/companion.mjs';
test('Ref2VA companion checks volume, name, digest and revision after a Pod switch', {
  skip: !existsSync(companion) && 'Local Ref2VA bridge unavailable',
}, async t => {
  const { approvedWeight } = await import(pathToFileURL(companion).href);
  const dir = mkdtempSync(join(tmpdir(), 'v2-companion-'));
  const db = new DatabaseSync(join(dir, '.lora.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true }); });
  const path = join(dir, 'config.json');
  const base = 'https://newpod-8188.proxy.runpod.net';
  const slot = { id: 'one', name: 'model.safetensors', sha256: 'a'.repeat(64), revision: 'b'.repeat(40) };
  writeFileSync(path, JSON.stringify({ providers: [{ id: 'local-minimax-h3', enabled: true, baseUrl: base }] }));
  writeFileSync(join(dir, 'lora-runpod.json'), JSON.stringify({ projectsRoot: dir, pod: 'oldpod', volume: 'q3gzmbb472' }));
  db.exec(`CREATE TABLE files(id TEXT, available INTEGER, source TEXT);
    CREATE TABLE installs(id TEXT, pod TEXT, name TEXT);
    INSERT INTO installs VALUES ('one','oldpod/q3gzmbb472','model.safetensors')`);
  db.prepare("INSERT INTO files VALUES ('one',1,?)").run(JSON.stringify({ ...slot, compatible: true }));
  assert.equal(approvedWeight(path, base, slot), true);
  for (const patch of [{ name: 'other' }, { sha256: 'f'.repeat(64) }, { revision: 'wrong' }]) {
    assert.equal(approvedWeight(path, base, { ...slot, ...patch }), false);
  }
  db.exec("UPDATE installs SET pod='newpod/other'");
  assert.equal(approvedWeight(path, base, slot), false);
  const installed = { ...slot, installedVolumeId: 'q3gzmbb472' };
  assert.equal(approvedWeight(path, base, installed), false);
  db.exec("DELETE FROM installs; UPDATE files SET source=json_set(source,'$.path','dir/model.safetensors')");
  assert.equal(approvedWeight(path, base, installed), true);
  assert.equal(approvedWeight(path, base, slot), true);
  assert.equal(approvedWeight(path, base, { ...slot, installedVolumeId: 'other' }), false);
  assert.equal(approvedWeight(path, base, { ...installed, name: 'other' }), false);
  db.exec("INSERT INTO installs VALUES ('one','oldpod/q3gzmbb472','model.safetensors'); UPDATE files SET available=0");
  assert.equal(approvedWeight(path, base, slot), false);
  db.exec("UPDATE files SET available=1, source=json_set(source,'$.compatible',0)");
  assert.equal(approvedWeight(path, base, slot), false);
});
