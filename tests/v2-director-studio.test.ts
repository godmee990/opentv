import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { actionStore } from '../server/v2/action-store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { directorSlot } from '../shared/v2/director-studio.ts';

test('rated director keeps reference order and reuses the confirmed shot without a second expansion', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-director-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const config = settingsStore(dir).update({ openrouter: { apiKey: 'fixture', sensitiveModel: 'rated' } });
  const lab = labStore(dir);
  const lora = lab.upsert({ fileName: 'sample.safetensors', triggerWords: 'azure' });
  const actions = actionStore(dir);
  actions.run(db => {
    db.exec(`INSERT INTO v2_action_poses(pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en,staging_guidance_zh)
      VALUES ('p','a','b','c','d','e','f','staging cue');
      INSERT INTO v2_action_pose_images(image_id,pose_id,local_orig_path,download_status)
      VALUES ('angle','p','angle.png','downloaded')`);
    db.prepare('INSERT INTO v2_action_lora_bindings(pose_id,lora_id,matched_terms_json) VALUES (?,?,?)').run('p', lora.id, '[]');
  });
  writeFileSync(join(dir, 'angle.png'), 'exact angle');
  const calls: { model: string; messages: { content: string }[] }[] = [];
  const forms: FormData[] = [];
  let content = 'note\n```json\n' + JSON.stringify({ reply: 'camera', shotScript: 'draft',
    recommendations: [{ poseId: 'p', reason: 'fits', recommendedLoraIds: [lora.id] }] }) + '\n```';
  const before = lab.loras.list();
  const api = v2Routes(dir, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/chat/completions')) {
      calls.push(JSON.parse(String(init?.body)));
      return content ? Response.json({ choices: [{ message: { content } }] })
        : Response.json({ error: { message: 'denied' } }, { status: 403 });
    }
    if (path === '/api/ref2va') return Response.json({ origin: config.localH3.comfyUrl });
    if (path.endsWith('/result.mp4')) return new Response('0000ftypmock');
    const id = path.split('/').at(-1);
    if (init?.body instanceof FormData) {
      forms.push(init.body);
      return Response.json({ id, prompt_id: 'job' }, { status: 202 });
    }
    return Response.json({ id, prompt_id: 'job', url: path + '/result.mp4' });
  });
  async function request(path: string, method = 'GET', body?: unknown, status = 200) {
    const res = await api.request(path, { method, body: body instanceof FormData ? body : JSON.stringify(body) });
    const data = await res.json();
    assert.equal(res.status, status, path + JSON.stringify(data));
    return data;
  }
  assert.deepEqual(lab.loras.list(), before);
  for (const role of ['female', 'male']) {
    const form = new FormData();
    form.set('file', new File([role], role + '.png'));
    form.set('slotRole', role);
    await request('/assets', 'POST', form);
  }
  const root = '/director-studio/sessions';
  const { session, shots: [shot] } = await request(root, 'POST', {});
  const path = root + '/' + session.sessionId;
  const target = '/director-studio/shots/' + shot.shotId;
  assert.equal(shot.includeTriggerWords, false);
  assert.equal(shot.selectedAssetIds.length, 2);
  const slot = '/prompts/' + directorSlot;
  const custom = await request(slot, 'PUT', { customText: 'custom direction' });
  const chat = () => request(path + '/chat', 'POST', { message: 'hello', pinnedPoseId: 'p', pinnedImageId: 'angle' });
  const reply = await chat();
  assert.equal(calls[0].messages[0].content, 'custom direction');
  assert.equal(calls[0].model, 'rated');
  assert.match(calls[0].messages[1].content, /actionKB.*staging cue.*angle/);
  const log = await request('/llm-logs/' + reply.traceId);
  assert.equal(log.entryPoint, 'director.rated_chat');
  assert.equal(log.promptSlotId, directorSlot);
  assert.equal(log.messages[0].text, 'custom direction');
  assert.deepEqual(reply.assistantMessage.recommendations[0],
    { poseId: 'p', imageId: 'angle', reason: 'fits', suggestedLoras: [lora.id], shotDraft: 'draft' });
  assert.equal((await request(slot + '/reset', 'POST', {})).activeText, custom.baselineText);
  content = 'plain';
  assert.equal((await chat()).assistantMessage.content, 'plain');
  content = '';
  assert.equal((await chat()).upstreamError.message, 'denied');
  content = 'expanded';
  for (const includeTriggerWords of [false, true]) {
    await request(target, 'PUT', { poseId: 'p', poseImageId: 'angle', shotScript: 'draft', loraId: lora.id,
      seed: 42, includeTriggerWords });
    const result = await request(target + '/expand', 'POST', {});
    assert.equal(result.assetManifest[2].refTag, '<Picture 3>');
    const audit = await request('/llm-logs/' + result.traceId);
    assert.equal(audit.messages[1].text.includes('azure'), includeTriggerWords);
    assert.equal(audit.messages[1].attachments[2].name, 'angle.png');
    assert.match(JSON.stringify(calls.at(-1)), /ZXhhY3QgYW5nbGU=/);
  }
  await request(target + '/render', 'POST', {}, 400);
  assert.match((await request(target + '/render', 'POST', { confirmed: true }, 400)).error, /RunPod/);
  lab.loras.save(lora.id, { ...lora, installStatus: 'installed' });
  const count = calls.length;
  for (let i = 0; i < 2; i++) {
    const { run } = await request(target + '/render', 'POST', { confirmed: true });
    assert.equal(run.seed, 42);
    assert.equal(forms[i].get('prompt_provider'), 'none');
    assert.equal(forms[i].get('prompt'), 'expanded');
    assert.equal(await (forms[i].get('ref-2.png') as File).text(), 'exact angle');
    await request('/lora-test/runs/' + run.runId);
  }
  assert.equal(calls.length, count);
  assert.equal((await request(path)).shots[0].status, 'done');
  await request(path, 'DELETE');
  assert.deepEqual(await request(root), []);
  assert.equal(lab.assets.list().length, 2);
  assert.equal(lab.runs.list().length, 2);
  actions.run(db => {
    for (const table of ['messages', 'shots']) assert.equal(db.prepare('SELECT * FROM v2_director_' + table).all().length, 0);
  });
});
