import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { labStore } from '../server/v2/lab-store.ts';
import { actionStore } from '../server/v2/action-store.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { promptStore } from '../server/v2/prompt-registry.ts';
import { auditStore } from '../server/v2/llm-audit-store.ts';
import { graded } from '../server/v2/quality-store.ts';
import { grade, classifyPipelineFit } from '../shared/v2/lora-quality.ts';

function fixture(t: TestContext, send: typeof fetch) {
  const dir = mkdtempSync(join(tmpdir(), 'quality-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const api = v2Routes(dir, send);
  async function request(path: string, method = 'GET', input?: unknown) {
    const response = await api.request(path, { method, body: JSON.stringify(input) });
    assert.ok(response.ok, path + response.status);
    return response.json();
  }
  async function wait(path: string) {
    for (let n = 0; n < 100; n++) {
      const status = await request(path);
      if (status.status !== 'running') return status;
      await delay(10);
    }
    throw new Error('Job timeout');
  }
  return { dir, request, wait, lab: labStore(dir) };
}

test('fit, completeness, community and manual grade precedence', t => {
  const { lab, dir } = fixture(t, async () => assert.fail());
  const item = lab.upsert({ fileName: 'Ref2VA_FL2V', triggerWords: 'pose', examples: [
    { id: '1', mediaKind: 'video', url: 'https://example.org', prompt: 'example' },
  ] });
  assert.equal(classifyPipelineFit(item), 'both');
  assert.equal(classifyPipelineFit(item, { compatible: false }), 'incompatible');
  assert.equal(classifyPipelineFit({ ...item, fileName: 'first-last-frame', displayName: 'I2V' }), 'fl2v_i2v');
  const q = graded(dir, [item])[0].quality;
  const [legacy] = graded(dir, [{ ...item, legacyId: 'record', examples: [], civitaiModelId: 'lora' }],
    new Map([['record', { original: 'https://civitai.com/models/42?modelVersionId=99\n**Example prompt:**\nTurn' }]]));
  assert.equal(legacy.quality.civitaiModelId, '42');
  assert.equal(legacy.quality.civitaiVersionId, '99');
  assert.equal(legacy.quality.breakdown.completenessScore, 17);
  assert.equal(q.qualityScore, 75);
  assert.equal(q.breakdown.communityScore, 10);
  const stats = { ...q, author: 'Sample', statsStatus: 'ok' as const, downloadCount: 99999, thumbsUpCount: 9999 };
  const prefs = { trustedAuthors: ['sample'], blockedAuthors: [] };
  assert.equal(grade(item, stats, 'ref2va', prefs).qualityScore, 100);
  item.rating = 'excellent';
  assert.equal(grade(item, q, 'fl2v_i2v', prefs).qualityScore, 95);
  assert.equal(grade(item, stats, 'ref2va', { ...prefs, blockedAuthors: ['Sample'] }).qualityScore, 0);
  item.rating = 'rejected';
  assert.equal(grade(item, stats, 'ref2va', prefs).qualityTier, 'C');
});

test('training declarations outrank prompt headings and manual choices survive refresh', async t => {
  const { lab, request } = fixture(t, async () => assert.fail('offline'));
  const item = lab.upsert({ fileName: 'h3.safetensors',
    usageGuide: 'Training Mode: FL2VA LoRA\n**Ref2VA Prompts**\n[reference generation]' });
  assert.equal(classifyPipelineFit(item), 'fl2v_i2v');
  const plain = { ...item, usageGuide: '[reference generation]' };
  assert.equal(classifyPipelineFit(plain), 'h3_general');
  assert.equal(classifyPipelineFit({ ...plain, usageGuide: 'FL2VA LoRA [reference generation]' }), 'fl2v_i2v');
  assert.equal(classifyPipelineFit({ ...plain, usageGuide: 'Created with I2V in mind. Ref2VA has not been tested.' }), 'fl2v_i2v');
  assert.equal(classifyPipelineFit({ ...plain, usageGuide: 'Supports FL2VA and Ref2V.' }), 'both');
  for (const tag of ['Ref2VA', 'r2v', 'reference-to-video', 'reference to video']) {
    assert.equal(classifyPipelineFit({ ...plain, tags: [tag] }), 'ref2va');
  }
  assert.equal(classifyPipelineFit(plain, undefined, undefined, 'Trained on FL2VA'), 'fl2v_i2v');
  const set = (pipelineFitOverride: string | null) =>
    request('/loras/' + item.id + '/pipeline-fit', 'PUT', { pipelineFitOverride });
  await set('both');
  await request('/loras/refresh-quality', 'POST', { fetchCivitai: false });
  const [saved] = await request('/loras');
  assert.equal(saved.quality.pipelineFitOverride, 'both');
  assert.equal(saved.quality.pipelineFit, 'both');
  assert.equal(saved.quality.breakdown.fitScore, 35);
  assert.equal((await set(null)).pipelineFit, 'fl2v_i2v');
});

for (const code of [403, 429]) test('exact version stats persist across a ' + code + ' stop', async t => {
  let calls = 0;
  const { request, wait, lab } = fixture(t, async url => {
    if (calls++) return new Response('', { status: code });
    const ids = new URL(String(url)).searchParams.getAll('ids');
    assert.equal(ids.length, 20);
    return Response.json({ items: ids.map(id => ({ id, creator: { username: 'Maker' }, stats: { downloadCount: 100 },
      modelVersions: [{ id: 42, stats: { downloadCount: 23 } }] })) });
  });
  for (let i = 1; i <= 41; i++) lab.upsert({ fileName: 'r2v-' + i, civitaiVersionId: '42', civitaiModelId: String(i) });
  await request('/loras/refresh-quality', 'POST', { fetchCivitai: true });
  const status = await wait('/loras/quality-status');
  assert.equal(status.status, 'stopped');
  assert.equal(status.succeeded, 20);
  await request('/loras/author-prefs', 'PUT', { trustedAuthors: [], blockedAuthors: ['maker'] });
  const [first] = await request('/loras');
  assert.equal(first.quality.downloadCount, 23);
  assert.equal(first.quality.qualityScore, 0);
  assert.equal(calls, 2);
});

test('authenticated Civitai challenges stop without retry or response disclosure', async t => {
  let calls = 0;
  const { request, wait, lab } = fixture(t, async () => {
    calls++;
    return new Response('<html>captcha synthetic-token</html>', { status: 503 });
  });
  await request('/settings', 'PUT', { civitai: { apiKey: 'synthetic-token' } });
  lab.upsert({ fileName: 'fixture', civitaiModelId: '1' });
  await request('/loras/refresh-quality', 'POST', { fetchCivitai: true });
  const job = await wait('/loras/quality-status');
  assert.equal(job.status, 'stopped');
  assert.doesNotMatch(JSON.stringify(job), /synthetic-token/);
  assert.equal(calls, 1);
});

test('pilot, audited selection, manual and dismissed entries, gaps', async t => {
  let denied = true;
  let calls = 0;
  const { request, wait, lab, dir } = fixture(t, async (_, init) => {
    calls++;
    const [system, user] = JSON.parse(String(init?.body)).messages;
    assert.equal(system.content, 'Curate');
    const { candidates } = JSON.parse(user.content);
    assert.equal(candidates.length, 7);
    if (denied) return new Response('{}', { status: 403 });
    const selected = candidates.map(({ id }: { id: string }, i: number) => ({
      loraId: id, score: 95 - i, reasonZh: 'A', reasonEn: 'Fidelity', angleNoteZh: 'B', angleNoteEn: 'Profile',
    }));
    return Response.json({ choices: [{ message: { content: JSON.stringify([{ selected }]) } }] });
  });
  settingsStore(dir).update({ openrouter: { apiKey: 'synthetic' } });
  promptStore(dir).update('v2.action_kb.lora_rerank', 'Curate');
  const store = actionStore(dir);
  store.run(db => db.exec(`INSERT INTO v2_action_poses(pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en)
    VALUES ('p','a','b','c','d','Turn','Turn'), ('q','a','b','c','d','Jump','Jump')`));
  const items = Array.from({ length: 9 }, (_, i) => lab.upsert({ fileName: 'turn_r2v_' + i }));
  lab.upsert({ fileName: 'turn', rating: 'rejected' });
  lab.upsert({ fileName: 'turn_FL2V' });
  await request('/actions/match-loras', 'POST');
  await request('/actions/poses/p/bindings', 'POST', { loraId: items[0].id });
  await request('/actions/poses/p/bindings/' + items[1].id, 'DELETE');
  await request('/actions/rerank-loras', 'POST');
  const stopped = await wait('/actions/rerank-status');
  assert.equal(stopped.status, 'stopped');
  assert.equal(calls, 1);
  assert.equal(auditStore(dir).get(stopped.traceId)?.httpStatus, 403);
  denied = false;
  await request('/actions/rerank-loras', 'POST');
  assert.equal((await wait('/actions/rerank-status')).succeeded, 2);
  const [pose] = store.list();
  assert.equal(pose.bindings.length, 6);
  lab.loras.save(items[0].id, { ...items[0], installStatus: 'installed' });
  const context = await request('/actions/director-context?rating=adult');
  const [bound] = context.poses[0].bindings;
  assert.equal(bound.installStatus, 'installed');
  assert.equal(bound.quality.qualityTier, 'B');
  assert.equal(bound.quality.pipelineFit, 'ref2va');
  assert.equal(bound.qualityTier, 'B');
  assert.equal(bound.pipelineFit, 'ref2va');
  assert.equal(pose.bindings[0].matchSource, 'manual');
  assert.equal(pose.bindings[1].fitReasonEn, 'Fidelity');
  assert.equal(auditStore(dir).get(pose.bindings[1].rerankTraceId!)?.entryPoint, 'action_kb.lora_rerank');
  assert.equal(store.run(db => db.prepare('SELECT dismissed FROM v2_action_lora_bindings WHERE lora_id=?').get(items[1].id)?.dismissed), 1);
  assert.deepEqual((await request('/actions/gaps'))[0].suggestedSearchTerms, ['Jump']);
});

test('Civitai key stays masked across patches and authenticates exact and fallback version stats', async t => {
  const calls: string[] = [];
  const { request, wait, lab } = fixture(t, async (url, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic-1234');
    calls.push(String(url));
    if (String(url).endsWith('models/2')) return new Response('', { status: 404 });
    if (String(url).endsWith('model-versions/33')) return Response.json({ id: 33, stats: { downloadCount: 8 } });
    return Response.json({ id: 1, nsfw: true, creator: { username: 'Maker' }, stats: { downloadCount: 100 },
      modelVersions: [{ id: 11, baseModelType: 'FL2VA', stats: { downloadCount: 5, thumbsUpCount: 3 } }] });
  });
  for (const patch of [{ civitai: { apiKey: 'synthetic-1234' } }, { civitai: { apiKey: ' ' } }, { openrouter: { maxRetries: 0 } }, undefined]) {
    const settings = await request('/settings', patch ? 'PUT' : 'GET', patch);
    assert.deepEqual(settings.civitai, { hasApiKey: true, last4: '1234' });
    assert.doesNotMatch(JSON.stringify(settings), /synthetic/);
  }
  for (const version of ['11', '22', '33']) lab.upsert({ fileName: version, civitaiVersionId: version, civitaiModelId: version === '33' ? '2' : '1' });
  await request('/loras/refresh-quality', 'POST', { fetchCivitai: true });
  assert.equal((await wait('/loras/quality-status')).succeeded, 3);
  assert.equal(calls.length, 3);
  const items = await request('/loras');
  const quality = (id: string) => items.find((item: { fileName: string }) => item.fileName === id).quality;
  assert.equal(quality('11').pipelineFit, 'fl2v_i2v');
  assert.equal(quality('11').author, 'Maker');
  assert.equal(quality('11').downloadCount, 5);
  assert.equal(quality('11').thumbsUpCount, 3);
  assert.equal(quality('22').downloadCount, 100);
  assert.equal(quality('33').downloadCount, 8);
  assert.deepEqual((await request('/settings', 'PUT', { civitai: { clearApiKey: true } })).civitai, { hasApiKey: false, last4: '' });
});
