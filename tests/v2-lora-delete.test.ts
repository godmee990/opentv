import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { labStore, LabError } from '../server/v2/lab-store.ts';
import { installRoutes } from '../server/v2/install-routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { runPod } from '../server/v2/runpod.ts';
import { syncCatalog } from '../server/v2/catalog.ts';
import { actionStore } from '../server/v2/action-store.ts';

test('remote cleanup validates every name, preserves failed rows and prevents sync resurrection', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'delete-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  settingsStore(dir).update({ localH3: { sshUser: 'mock', sshKeyPath: join(dir, 'mock') } });
  const { upsert, loras } = labStore(dir);
  const scripts: string[] = [];
  const api = installRoutes(dir, dir, async () => { throw Error('offline'); }, undefined,
    (target, file, report, _, names) => runPod(target, file, report, async (_, script, line) => {
      scripts.push(script);
      if (script.includes('offline.safetensors')) throw Error('offline');
      line(script.split('echo ').at(-1)!);
    }, names));
  api.onError((e, c) => c.json({ error: e.message }, e instanceof LabError ? e.status : 400));
  const post = (path: string, data = {}) => api.request('/loras/' + path, { method: 'POST', body: JSON.stringify(data) });
  for (const fileName of ['../bad.safetensors', 'bad;.safetensors', 'PIKA_h3_flex_turbo.safetensors',
    'minimax_h3_ref2v_turbo2.safetensors', 'minimax_h3_fl2v_turbo.safetensors', 'minimax_h3_open_regenerate.safetensors']) {
    const row = upsert({ fileName });
    assert.equal((await post(row.id + '/delete')).status, 400);
    assert.ok(loras.get(row.id));
  }
  const row = upsert({ fileName: 'ok.safetensors', rating: 'rejected', fileSizeBytes: 87 });
  const failed = upsert({ fileName: 'offline.safetensors', rating: 'rejected' });
  loras.save(row.id, { ...row, installStatus: 'installed', legacyFileNames: ['alias.safetensors'] });
  loras.save(failed.id, { ...failed, installStatus: 'installed' });
  const run = actionStore(dir).run;
  run(db => db.prepare("INSERT INTO v2_lora_quality(lora_id,stats) VALUES (?, '{}')").run(row.id));
  assert.equal((await post('purge-rejected')).status, 400);
  assert.equal(scripts.length, 0);
  assert.equal((await post(failed.id + '/delete')).status, 502);
  assert.equal(loras.get(failed.id).rating, 'rejected');
  const preview = await (await api.request('/loras/rejected-preview')).json();
  assert.equal(preview.totalBytes, 87);
  const result = await (await post('purge-rejected', { confirmed: true })).json();
  assert.equal(result.purgedCount, 1);
  assert.equal(result.remoteDeletedCount, 1);
  assert.equal(result.failed[0].id, failed.id);
  assert.match(scripts.at(-1)!, /rm -f -- .*ok\.safetensors[\s\S]*rm -f -- .*alias\.safetensors/);
  assert.equal(run(db => db.prepare('SELECT * FROM v2_lora_quality').get()), undefined);
  const source = new DatabaseSync(join(dir, '.lora.sqlite'));
  source.exec('CREATE TABLE files(id TEXT, source TEXT)');
  source.prepare('INSERT INTO files VALUES (?,?)').run('old', JSON.stringify({ path: row.fileName, sha256: 'a'.repeat(64) }));
  source.close();
  syncCatalog(dir, dir, settingsStore(dir).read().localH3, ['alias.safetensors']);
  assert.equal(loras.list().length, 7);
  assert.equal((await post('import', { fileName: row.fileName })).status, 200);
  assert.equal(run(db => db.prepare('SELECT * FROM v2_deleted_loras').get()), undefined);
});
