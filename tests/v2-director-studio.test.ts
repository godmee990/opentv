import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { actionStore } from '../server/v2/action-store.ts';
import { directorStore } from '../server/v2/director-store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { directorSlot, groupDirectorLoras } from '../shared/v2/director-studio.ts';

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
  const tags = '[reference generation] <Picture 1> <Picture 2> <Picture 3> <Subject 1> <Subject 2>';
  const script = (text: string) => ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description',
    'overall_soundscape', 'non_diegetic_music'].map((key, index) => key + ':\n' + (index ? '' : tags) + text).join('\n\n');
  const zh = script('\u955c\u5934\u63a8\u8fd1');
  const en = script('Push in');
  let translation = zh;
  const before = lab.loras.list();
  const catalog = ['a', 'b', 'c', 'd'].map((id, index) => ({
    ...lora, id, installStatus: index < 2 ? 'not_installed' as const : 'installed' as const,
  }));
  const pose = actions.list()[0];
  const bindings = ['a', 'c', 'a'].map(loraId => ({ ...pose.bindings[0], loraId }));
  const { linked, others } = groupDirectorLoras(catalog, { bindings });
  assert.deepEqual(linked.map(a => a.id), ['c', 'a']);
  assert.deepEqual(others.map(a => a.id), ['d', 'b']);
  assert.equal(new Set([...linked, ...others]).size, catalog.length);
  assert.equal(groupDirectorLoras(catalog).others.length, catalog.length);
  const api = v2Routes(dir, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/chat/completions')) {
      calls.push(JSON.parse(String(init?.body)));
      const prompt = calls.at(-1)?.messages.at(-1)?.content;
      if (typeof prompt === 'string' && prompt.startsWith('Translate into')) {
        const message = translation ? { content: translation } : { refusal: 'refused' };
        return Response.json({ choices: [{ message }] });
      }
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
  assert.equal(shot.includeTriggerWords, true);
  assert.deepEqual([shot.qualityPreset, shot.width, shot.height, shot.durationSec], ['fast', 640, 352, 15]);
  assert.equal(shot.selectedAssetIds.length, 2);
  const slot = '/prompts/' + directorSlot;
  const custom = await request(slot, 'PUT', { customText: 'custom direction' });
  const chat = () => request(path + '/chat', 'POST', { message: 'hello', pinnedPoseId: 'p', pinnedImageId: 'angle' });
  const reply = await chat();
  assert.equal((await request(path)).session.title, 'e');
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
  content = en;
  const chosen = await request(target, 'PUT', { loraId: lora.id });
  assert.equal(chosen.customTriggerWords, 'azure');
  await request(target, 'PUT', { customTriggerWords: '  cobalt  ' });
  assert.equal((await request(path)).shots[0].customTriggerWords, '  cobalt  ');
  assert.equal(lab.loras.get(lora.id).triggerWords, 'azure');
  for (const includeTriggerWords of [false, true]) {
    await request(target, 'PUT', { poseId: 'p', poseImageId: 'angle', shotScript: 'draft', loraId: lora.id,
      seed: 42, includeTriggerWords });
    const result = await request(target + '/expand', 'POST', {});
    assert.equal(result.assetManifest[2].refTag, '<Picture 3>');
    const audit = await request('/llm-logs/' + result.traceId);
    assert.equal(audit.messages[1].text.includes('LoRA trigger words: cobalt\n'), includeTriggerWords);
    assert.equal(audit.messages[1].text.includes('azure'), false);
    assert.equal(result.shot.ref2vaPrompt, en);
    assert.equal(result.shot.ref2vaPromptZh, zh);
    const translated = await request('/llm-logs/' + result.shot.translateTraceId);
    assert.equal(translated.promptSlotId, 'v2.ref2va.translate_bilingual');
    assert.equal(translated.entryPoint, 'director.ref2va_translate');
    assert.equal(translated.model, 'rated');
    assert.equal(audit.messages[1].attachments[2].name, 'angle.png');
    assert.match(JSON.stringify(calls.at(-2)), /ZXhhY3QgYW5nbGU=/);
  }
  translation = '';
  const refused = await request(target + '/expand', 'POST', {});
  assert.equal(refused.translationWarning, 'refused');
  assert.equal(refused.shot.ref2vaPrompt, en);
  content = zh;
  const direct = await request(target + '/expand', 'POST', {});
  assert.equal(direct.shot.ref2vaPromptZh, zh);
  assert.equal(direct.shot.ref2vaPrompt, '');
  assert.equal(direct.shot.translateTraceId, null);
  const edited = zh + '\u6162';
  const patch = await request(target, 'PUT', { ref2vaPromptZh: edited });
  assert.equal(patch.ref2vaZhDirty, true);
  for (translation of [en.replace('summary:', ''), en.replace('summary:', 'other:'),
    en.replace('<Picture 1>', ''), en + '<Picture 9>', zh]) {
    assert.equal((await request(target + '/translate-en', 'POST', {})).status, 'error');
  }
  const textZh = edited + '\u8f6c\u8eab';
  translation = en.replace('<Picture 1> <Picture 2>', '<Picture 2> <Picture 1> <Picture 1>') + ' slowly';
  const synced = await request(target + '/translate-en', 'POST', { textZh });
  assert.equal(synced.shot.ref2vaPromptZh, textZh);
  assert.equal(synced.shot.ref2vaZhDirty, false);
  assert.equal(synced.shot.translateTraceId, synced.traceId);
  assert.equal(synced.ref2vaPrompt, translation);
  const trace = await request('/llm-logs/' + synced.traceId);
  assert.equal(trace.messages[1].text.endsWith(textZh), true);
  await request(target + '/render', 'POST', {}, 400);
  assert.match((await request(target + '/render', 'POST', { confirmed: true }, 400)).error, /RunPod/);
  lab.loras.save(lora.id, { ...lora, installStatus: 'installed' });
  const count = calls.length;
  for (let i = 0; i < 2; i++) {
    const qualityPreset = i ? 'portrait_fast' : 'standard';
    const { run, shot: saved } = await request(target + '/render', 'POST', { confirmed: true, qualityPreset, durationSec: 9 });
    assert.equal(saved.qualityPreset, qualityPreset);
    assert.equal(run.qualityPreset, qualityPreset);
    assert.deepEqual(JSON.parse(String(forms[i].get('settings'))), { width: i ? 352 : 832, height: i ? 640 : 480, duration: 9, seed: 42 });
    assert.equal(run.seed, 42);
    assert.equal(forms[i].get('prompt_provider'), 'none');
    assert.equal(forms[i].get('prompt'), translation);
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

test('upgrading an existing shot preserves opt-out and enables triggers for new sessions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const store = directorStore(dir);
  const input = { title: 'existing', params: {}, model: null };
  const id = store.create(input, []);
  const [shot] = store.shots(id);
  store.save({ ...shot, includeTriggerWords: false, ref2vaPrompt: 'original' });
  actionStore(dir).run(db => {
    for (const column of ['custom_trigger_words', 'ref2va_prompt_zh', 'ref2va_zh_dirty', 'translate_trace_id']) {
      db.exec('ALTER TABLE v2_director_shots DROP COLUMN ' + column);
    }
  });
  const upgraded = directorStore(dir);
  const existing = upgraded.shot(shot.shotId);
  assert.equal(existing.ref2vaPrompt, 'original');
  assert.equal(existing.includeTriggerWords, false);
  assert.equal(existing.ref2vaZhDirty, false);
  assert.equal(existing.customTriggerWords, null);
  assert.equal(directorStore(dir).shots(upgraded.create(input, []))[0].includeTriggerWords, true);
});

test('director numbers empty sessions uniquely and migrates only generic action titles', t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-titles-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const store = directorStore(dir);
  const create = (title: string) => store.create({ title, model: null, params: {} }, []);
  const first = create('Session 1');
  const next = create('Session 1');
  store.remove(first);
  const last = create('Session 1');
  assert.equal(store.session(next).title, 'Session 2');
  assert.equal(store.session(last).title, 'Session 3');
  const custom = create('Custom');
  const zh = create('\u4f1a\u8bdd 1');
  actionStore(dir).run(db => db.exec(`INSERT INTO v2_action_poses(pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en)
    VALUES ('p','a','b','c','d','Action','f'); UPDATE v2_director_shots SET pose_id='p'`));
  const upgraded = directorStore(dir);
  assert.equal(upgraded.session(next).title, 'Action');
  assert.equal(upgraded.session(zh).title, 'Action');
  assert.equal(upgraded.session(custom).title, 'Custom');
});
