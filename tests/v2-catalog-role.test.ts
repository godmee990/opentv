import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { auditStore } from '../server/v2/llm-audit-store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { actionStore } from '../server/v2/action-store.ts';
import { rerank } from '../server/v2/action-rerank.ts';
import { matchLoras } from '../server/v2/action-match.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { benchmarkCandidates } from '../shared/v2/batch-eval.ts';
import { groupDirectorLoras } from '../shared/v2/director-studio.ts';
import { protectedWeight } from '../shared/v2/lora-delete.ts';
import type { Lora } from '../shared/v2/lab.ts';

const turbo = ['pika_h3_flex_turbo_8step_hd_ref2va', 'pika_h3_flex_turbo_8step_hd_fl2va',
  'minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16', 'minimax_h3_fl2v_turbo_8step_v1.2_768p_comfyui_bf16',
  'minimax_h3_open_regenerate_2k_ic_comfy_bf16'].map(name => name + '.safetensors');
const wan = ['NF-22-L-e8.safetensors', 'NF-22-H-e8.safetensors'];
const valid = ['MMH3_AllInOne-000004.comfy', 'MiniMax-H3_Futa_Transformations_LoRA_V5.1',
  'Tentacles (Animation) MiniMaxH3 v1', 'MiniMax3_Boob Physics_v1', 'minimax_h3_lms_v1.0_r64']
  .map(name => name + '.safetensors');

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-role-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('migration and repeated sync keep all roles, aliases and effective fit overrides', async t => {
  const dir = fixture(t);
  const old = new DatabaseSync(join(dir, 'llm-audit.sqlite'));
  old.exec("CREATE TABLE v2_loras(id TEXT PRIMARY KEY,record TEXT NOT NULL,fileName TEXT GENERATED ALWAYS AS (json_extract(record,'$.fileName')) UNIQUE)");
  const original = JSON.stringify({ id: 'old', fileName: turbo[0], tags: [], triggerWords: '', notes: 'keep' });
  old.prepare("INSERT INTO v2_loras(id,record) VALUES('old',?)").run(original);
  old.close();
  const config = settingsStore(dir).read().localH3;
  const send: typeof fetch = async url => String(url).endsWith('/api/ref2va')
    ? Response.json({ origin: config.comfyUrl }) : Response.json([...turbo, ...wan, ...valid]);
  const api = v2Routes(dir, send);
  async function request(path: string, method = 'GET', body?: unknown) {
    const res = await api.request('/loras' + path, { method, body: JSON.stringify(body) });
    assert.ok(res.ok, path + res.status);
    return res.json();
  }
  assert.deepEqual(await request(''), []);
  const { run } = auditStore(dir);
  assert.equal(run(db => db.prepare('SELECT record FROM v2_loras').get()?.record), original);
  for (const fileName of valid) await request('/import', 'POST', { fileName, displayName: 'Wan2.2 / Minimax H3' });
  for (let n = 0; n < 2; n++) {
    await request('/sync', 'POST');
    const all: Lora[] = await request('?includeExcluded=1');
    assert.equal(all.length, 12);
    assert.deepEqual((await request('?includeExcluded=false')).map((l: Lora) => l.fileName).sort(), [...valid].sort());
    assert.deepEqual((await request('/excluded')).counts, { systemTurbo: 5, incompatible: 2, total: 7 });
    for (const [role, names] of [['system_turbo', turbo], ['incompatible', wan]] as const) {
      const rows: Lora[] = await request('?role=' + role);
      assert.deepEqual(rows.map(l => l.fileName).sort(), [...names].sort());
      for (const row of rows) {
        assert.equal(row.catalogRole, role);
        assert.equal(protectedWeight(row), role === 'system_turbo');
        assert.equal(run(db => db.prepare('SELECT catalog_role FROM v2_loras WHERE id=?').get(row.id)?.catalog_role), role);
      }
    }
    assert.equal(benchmarkCandidates(all, 'installed').length, valid.length);
    assert.equal(groupDirectorLoras(all).others.length, valid.length);
  }
  const id = (await request(''))[0].id;
  const override = (key: string, pipelineFitOverride: string) =>
    request('/' + key + '/pipeline-fit', 'PUT', { pipelineFitOverride });
  await override('old', 'ref2va');
  await override(id, 'incompatible');
  await request('/refresh-quality', 'POST', {});
  await request('/sync', 'POST');
  assert.equal(labStore(dir).loras.get(id).catalogRole, 'incompatible');
  assert.equal(labStore(dir).loras.get('old').catalogRole, 'system_turbo');
  await override(id, 'h3_general');
  assert.equal(labStore(dir).loras.active().length, valid.length);
  const imported = await request('/import', 'POST', { fileName: 'Wan2.2_video.safetensors' });
  assert.equal(imported.catalogRole, 'incompatible');
  const model = await request('/import', 'POST', { fileName: 'opaque.safetensors', baseModel: 'Wan 2.2' });
  assert.equal(model.catalogRole, 'incompatible');
});

test('excluded files never enter new work, while history and stored manual bindings survive', async t => {
  const dir = fixture(t);
  const api = v2Routes(dir, async () => assert.fail('offline'));
  const { upsert, loras, assets } = labStore(dir);
  const actions = actionStore(dir);
  const post = (path: string, body: unknown) => api.request(path, { method: 'POST', body: JSON.stringify(body) });
  for (const slotRole of ['male', 'female'] as const) {
    assets.save(slotRole, { id: slotRole, slotRole, label: slotRole, fileName: 'a.png', storagePath: 'a.png',
      enabledByDefault: true, sortOrder: 0, mediaKind: 'image', mimeType: 'image/png', byteSize: 5, createdAt: '' });
  }
  const item = upsert({ fileName: 'pivot.safetensors' });
  const batch = await (await post('/batch-evals', { loraIds: [item.id] })).json();
  actions.run(db => {
    db.exec("INSERT INTO v2_action_poses(pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en) VALUES ('pose','a','b','c','d','Pivot','Pivot')");
    db.prepare("INSERT INTO v2_action_lora_bindings(pose_id,lora_id,match_source,matched_terms_json) VALUES('pose',?,'manual','[]')").run(item.id);
  });
  assert.equal(actions.list()[0].bindings.length, 1);
  await api.request('/loras/' + item.id + '/pipeline-fit', { method: 'PUT', body: JSON.stringify({ pipelineFitOverride: 'incompatible' }) });
  const system = upsert({ fileName: turbo[0], rating: 'excellent', triggerWords: 'pivot', civitaiModelId: '42' });
  for (const row of [system, loras.get(item.id)]) {
    loras.save(row.id, { ...row, installStatus: 'installed' });
    const res = await post('/batch-evals', { loraIds: [row.id] });
    assert.equal(res.status, 400);
    assert.match(await res.text(), /Excluded LoRA/);
    assert.equal((await post('/loras/extract-cards', { loraId: row.id })).status, 400);
  }
  assert.equal((await post('/loras/' + system.id + '/delete', {})).status, 400);
  assert.equal((await (await post('/loras/extract-cards', {})).json()).total, 0);
  assert.equal((await (await post('/loras/refresh-quality', { fetchCivitai: true })).json()).total, 0);
  assert.equal(matchLoras(actions, loras.list()).bindings, 0);
  assert.equal(actions.list(true)[0].bindings.length, 0);
  assert.equal(actions.run(db => db.prepare('SELECT count(*) n FROM v2_action_lora_bindings').get()?.n), 1);
  const job = { status: 'running' as const, processed: 0, total: 1, failed: 0, succeeded: 0 };
  await rerank(dir, actions, async () => assert.fail('no candidates'), job, actions.list());
  assert.equal(job.succeeded, 1);
  const historical = await (await api.request('/batch-evals/' + batch.batchId)).json();
  assert.equal(historical.items[0].loraFileName, item.fileName);
});
