import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runCommand } from '../server/child-processes.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { actionStore } from '../server/v2/action-store.ts';
import { directorStore } from '../server/v2/director-store.ts';
import { applyContinuityTag, shotReferences } from '../server/v2/director-references.ts';
import { submission } from '../server/v2/h3-render.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { auditStore } from '../server/v2/llm-audit-store.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { buildFl2vaPrompt, type DirectorDetail } from '../shared/v2/director-studio.ts';

test('FL2VA keeps motion, camera, sound and missing triggers only', () => {
  const prompt = [
    '[reference generation from <Picture 1>]', 'subject_definitions: fully_preserved',
    'summary: Skip this.', 'retention_analysis: attribute_transfer',
    'DETAILED_DESCRIPTION :', '[Shot 2] <Subject 1> turns. Camera tracks left.',
    'prev_last_frame <Picture 2> attribute_transfer fully_preserved',
    'overall_soundscape: [Shot 2] Footsteps.', 'non_diegetic_music: Skip this too.',
  ].join('\n');
  assert.equal(buildFl2vaPrompt(prompt, 'Skip', 'Camera, dolly'), 'dolly\nturns. Camera tracks left.\nFootsteps.');
  assert.equal(buildFl2vaPrompt('summary: [Shot 1] Walk.', 'Skip', ''), 'Walk.');
  assert.equal(buildFl2vaPrompt('summary: <Picture 1>', 'Turn.', ''), 'Turn.');
});

test('legacy session survives repeat additive migration', t => {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const store = directorStore(dir);
  const id = store.create({ title: 'Existing', model: null, params: {} }, ['actor']);
  const shot = store.save({ ...store.shots(id)[0], shotScript: 'keep', includeTriggerWords: false });
  actionStore(dir).run(db => db.exec('ALTER TABLE v2_director_sessions DROP COLUMN mode; ALTER TABLE v2_director_shots DROP COLUMN continuity_mode'));
  const upgraded = directorStore(dir);
  assert.equal(upgraded.session(id).mode, 'single');
  assert.equal(upgraded.session(id).storyBible.targetDurationSec, 35);
  assert.deepEqual(directorStore(dir).shot(shot.shotId), shot);
});

test('screenwriter dd55c8da persists six fenced shots in JSON mode', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'director-plan-'));
  t.after(() => rmSync(dir, { recursive: true }));
  settingsStore(dir).update({ openrouter: { apiKey: 'mock', sensitiveModel: 'google/gemini-3-flash-preview' } });
  const store = directorStore(dir);
  const item = labStore(dir).upsert({ fileName: 'walk.safetensors', rating: 'good' });
  const id = store.create({ title: 'Walk', model: null, params: {} }, []);
  const shots = [4, 7.5, 20, 5, 5, 5].map((durationSec, i) => ({
    title: String(i), phase: 'setup', durationSec, loraId: i ? null : '', continuityMode: 'none', shotScript: 'Walk',
  }));
  const json = JSON.stringify({ storyBible: {}, shots });
  for (const content of ['```json\n' + json + '\n```', '```\n' + json + '\n```', 'Storyboard: ' + json + ' Done.']) {
    const api = v2Routes(dir, async (_, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)).response_format, { type: 'json_object' });
      return Response.json({ choices: [{ message: { content } }] });
    });
    const res = await api.request('/director/sessions/' + id + '/sequence/plan', {
      method: 'POST', body: JSON.stringify({ premise: 'Walk', targetDurationSec: 43 }),
    });
    assert.equal(res.status, 200);
    const saved = store.shots(id);
    assert.deepEqual(saved.map(s => s.durationSec), [5, 8, 15, 5, 5, 5]);
    assert.ok(saved.every(s => s.loraId === item.id));
    assert.equal(saved[1].continuityMode, 'prev_last_frame');
  }
});

test('ordered storyboard, audited expansion, H3 handoff, JPEG polish and mixed audio stitch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sequence-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const config = settingsStore(dir).update({ openrouter: { apiKey: 'fixture-key', sensitiveModel: 'rated' } });
  const lab = labStore(dir);
  const item = lab.upsert({ fileName: 'camera.safetensors', rating: 'excellent' });
  lab.loras.save(item.id, { ...item, installStatus: 'installed' });
  lab.upsert({ fileName: 'skip.safetensors', rating: 'rejected' });
  lab.upsert({ fileName: 'pika_h3_flex_turbo.safetensors', rating: 'good' });
  const excluded = lab.upsert({ fileName: 'other.safetensors', rating: 'excellent' });
  const audit = auditStore(dir);
  actionStore(dir).run(db => db.exec(`INSERT INTO v2_action_poses(pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en)
    VALUES ('p','a','b','c','d','e','f');
    INSERT INTO v2_action_pose_images(image_id,pose_id,local_orig_path,download_status)
    VALUES ('angle','p','angle.png','downloaded')`));
  writeFileSync(join(dir, 'angle.png'), 'angle');
  let interrupt = 0;
  let holdRender = false;
  const forms: FormData[] = [];
  const calls: string[] = [];
  const prompt = (value: string) => ['subject_definitions','summary','retention_analysis','detailed_description',
    'overall_soundscape','non_diegetic_music'].map(k => '  ' + k.toUpperCase() + ' :\n' + value).join('\n');
  const api = v2Routes(dir, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/chat/completions')) {
      const request = JSON.parse(String(init?.body));
      calls.push(JSON.stringify(request));
      const plan = { storyBible: { lightingStyle: 'warm' }, shots: ['setup','buildup'].map((phase,i) => ({
        title: phase, phase, durationSec: 5, loraId: i ? 'invalid' : item.id, poseId: 'p', poseImageId: 'angle',
        shotScript: 'Turn', transitionNote: 'hand off ' + i,
      })) };
      const content = JSON.stringify(calls.length === 1 ? plan : { ref2vaPromptZh: prompt('转身'), ref2vaPromptEn: prompt('Turn') });
      assert.deepEqual(request.response_format, { type: 'json_object' });
      return Response.json({ choices: [{ message: { content: '```json\n' + content + '\n```' } }] });
    }
    if (path === '/api/ref2va') return Response.json({ origin: config.localH3.comfyUrl, capabilities: { fl2va: true } });
    if (path.endsWith('/result.mp4')) return new Response(readFileSync(join(dir, forms.length === 1 || forms.length === 3 ? 'audio.mp4' : 'silent.mp4')));
    if (path === '/interrupt' && init?.method === 'POST') {
      interrupt++;
      return Response.json({});
    }
    if (init?.body instanceof FormData) forms.push(init.body);
    if (holdRender) return Response.json({ id: path.split('/').at(-1), prompt_id: 'active', progressPercent: 10 }, { status: 202 });
    return Response.json({ id: path.split('/').at(-1), prompt_id: 'job', url: path + '/result.mp4' });
  });
  async function request(path: string, method = 'GET', body?: unknown, expected = 200) {
    const res = await api.request(path, { method, body: body instanceof FormData ? body : JSON.stringify(body) });
    const data = await res.json();
    assert.equal(res.status, expected, path + JSON.stringify(data));
    return data;
  }
  await request('/loras/' + excluded.id + '/pipeline-fit', 'PUT', { pipelineFitOverride: 'incompatible' });
  let sceneAssetId = '';
  for (const role of ['female','male','other']) {
    const form = new FormData();
    form.set('file', new File([role], role + '.png'));
    form.set('slotRole', role);
    sceneAssetId = (await request('/assets', 'POST', form)).id;
  }
  const root = '/director/sessions';
  const path = root + '/' + (await request(root, 'POST', {})).session.sessionId;
  const post = (suffix: string, data = {}, status = 200) => request(path + '/' + suffix, 'POST', data, status);
  async function settled() {
    for (let i = 0; i < 120; i++) {
      const d: DirectorDetail = await request(path);
      if (d.session.sequenceStatus === 'done') return d;
      assert.notEqual(d.session.sequenceStatus, 'failed', JSON.stringify(d.shots) + d.session.sequenceError);
      await delay(100);
    }
    throw new Error('Queue timed out');
  }
  const planned = await post('sequence/plan', { premise: 'At dawn', targetDurationSec: 10, sceneAssetId });
  assert.equal(audit.get(planned.traceId)?.promptSlotId, 'v2.director.sequence_plan');
  const call = JSON.parse(calls[0]);
  assert.equal(call.max_tokens, 4096);
  assert.equal(call.model, 'rated');
  assert.deepEqual(JSON.parse(call.messages[1].content).catalog.map((a: { loraId: string }) => a.loraId), [item.id]);
  const [a,b] = planned.shots;
  assert.equal(b.loraId, item.id);
  const added = await post('shots');
  const third = added.shots[2].shotId;
  const reordered = await post('shots/reorder', { shotIds: [third,a.shotId,b.shotId] });
  assert.equal(reordered.shots[1].continuityStale, true);
  const removed = await request(path + '/shots/' + third, 'DELETE');
  assert.deepEqual(removed.shots.map((s: { shotIndex: number }) => s.shotIndex), [1,2]);
  await post('sequence/expand', {}, 202);
  const expanded = await settled();
  assert.match(calls[2], /hand off 0/);
  assert.match(calls[2], /warm/);
  assert.match(calls[1], /For Shot 1 or when either is absent, NEVER mention prev_last_frame or a previous shot/);
  assert.match(calls[2], /prev_last_frame/);
  for (const s of expanded.shots) {
    assert.equal(s.ref2vaPromptZh, prompt('转身'));
    assert.equal(s.ref2vaPrompt, prompt('Turn'));
    assert.equal(audit.get(s.expandTraceId!)?.promptSlotId, 'v2.director.sequence_expand');
  }
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg) return t.diagnostic('Install FFmpeg to exercise render, continuity and stitch');
  for (const audio of [true,false]) await runCommand(ffmpeg, ['-nostdin','-loglevel','error','-f','lavfi','-i',
    'color=c=blue:s=96x64:r=24', ...audio ? ['-f','lavfi','-i','sine=frequency=440:sample_rate=32000','-c:a','aac'] : [],
    '-t',audio ? '9' : '7','-c:v','libx264',join(dir, audio ? 'audio.mp4' : 'silent.mp4')]);
  await post('sequence/render', {}, 202);
  const done = await settled();
  assert.equal(done.shots[1].status, 'done');
  assert.equal(forms.length, 2);
  assert.equal(forms[1].get('prompt_provider'), 'none');
  assert.equal(JSON.parse(String(forms[1].get('loras'))).length, 1);
  const text = String(forms[1].get('prompt'));
  assert.equal(text.match(/<Picture 4>/g)?.length, 2);
  assert.equal(applyContinuityTag(text, '<Picture 4>', false), text);
  const store = directorStore(dir);
  const id = done.session.sessionId;
  assert.ok(done.shots.every(s => s.width === 640 && s.height === 352));
  await request(path + '/shots/quality', 'PUT', { qualityPreset: 'standard' });
  assert.ok(store.shots(id).every(s => s.qualityPreset === 'standard' && s.width === 832 && s.height === 480));
  assert.deepEqual(store.shots(id).map(s => s.runId), done.shots.map(s => s.runId));
  await request(path + '/shots/quality', 'PUT', { qualityPreset: 'fast' });
  await post('sequence/render', { qualityPreset: 'standard' }, 202);
  const upgraded = await settled();
  assert.equal(forms.length, 4);
  for (const form of forms.slice(2)) {
    const settings = JSON.parse(String(form.get('settings')));
    assert.equal(settings.width, 832);
    assert.equal(settings.height, 480);
  }
  assert.notEqual(upgraded.shots[0].runId, done.shots[0].runId);
  assert.ok(upgraded.shots[1].continuityFramePath?.endsWith(upgraded.shots[0].runId + '.jpg'));
  await post('sequence/render', { qualityPreset: 'standard' }, 202);
  await settled();
  assert.equal(forms.length, 4);
  const files = shotReferences(dir, done.shots[1]);
  assert.deepEqual(files.map(f => f.label), ['male.png','female.png','other.png','prev_last_frame','angle']);
  const extra = Array.from({ length: 9 }, (_, index) => {
    const id = 'extra-' + index;
    return lab.assets.save(id, { ...files[2], id }).id;
  });
  const capped = shotReferences(dir, { ...done.shots[1], selectedAssetIds: [...a.selectedAssetIds, ...extra] });
  assert.equal(capped.length, 9);
  assert.deepEqual(capped.slice(-2).map(a => a.id), ['prev_last_frame', 'angle']);
  const frame = await api.request('/director/continuity-frames/' + files[3].storagePath.split('/')[1]);
  assert.equal(frame.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(Buffer.from(await frame.arrayBuffer()).readUInt16BE(), 0xffd8);
  const invalid = await api.request('/director/continuity-frames/config.json');
  assert.equal(invalid.status, 404);
  const polished = await post('shots/' + b.shotId + '/continuity-polish');
  assert.match(calls[3], /data:image\/jpeg;base64,/);
  assert.equal(audit.get(polished.traceId)?.promptSlotId, 'v2.director.continuity_polish');
  await post('sequence/render', {}, 202);
  await settled();
  const edited = await request('/director/shots/' + a.shotId, 'PUT', { shotScript: 'Edited after rendering' });
  assert.equal(edited.status, 'ref2va_ready');
  const onlySecond = { shotIds: [b.shotId], skipDone: false };
  await post('shots/' + a.shotId + '/extract-last-frame');
  await post('sequence/render', onlySecond, 202);
  const soft = await settled();
  assert.equal(soft.shots[0].continuityMode, 'none');
  assert.equal(soft.shots[0].status, 'ref2va_ready');
  assert.equal(forms.at(-1)!.has('mode'), false);
  assert.equal(soft.shots[1].status, 'done');
  assert.match(String(forms.at(-1)!.get('prompt')), /<Picture 4>/);
  await post('shots');
  const locked = await request('/director/shots/' + b.shotId, 'PUT', {
    continuityMode: 'prev_last_frame_first', customTriggerWords: 'dolly',
    ref2vaPrompt: prompt('[Shot 2] <Subject 1> Turn.'),
  });
  store.save({ ...locked, status: 'done', continuityStale: false });
  await post('sequence/render', { shotIds: [b.shotId] }, 202);
  const result = await settled();
  const shot = result.shots[1];
  const run = result.runsByShotId[b.shotId];
  await assert.rejects(submission(config.localH3, dir, dir, async () => Response.json({ origin: config.localH3.comfyUrl }),
    JSON.parse(run.h3PayloadSummaryJson), []), /restart 8199 bridge/);
  assert.equal(run.h3Mode, 'fl2va');
  assert.equal(JSON.parse(run.h3PayloadSummaryJson).mode, 'fl2va');
  assert.deepEqual(run.assetIds, ['prev_last_frame']);
  assert.equal(shot.status, 'done');
  assert.ok(result.shots[2].continuityFramePath?.endsWith(shot.runId + '.jpg'));
  const form = forms.at(-1)!;
  assert.equal(form.get('mode'), 'fl2va');
  assert.equal(form.get('prompt_provider'), 'none');
  assert.equal(form.get('prompt'), 'dolly\nTurn.\nTurn.');
  assert.deepEqual(JSON.parse(String(form.get('references_json'))).references, [{ kind: 'image', file: 'ref-0.jpg' }]);
  assert.deepEqual(Buffer.from(await (form.get('ref-0.jpg') as File).arrayBuffer()), readFileSync(join(dir, shot.continuityFramePath!)));
  await request(path + '/shots/' + result.shots[2].shotId, 'DELETE');
  const stitched = await post('sequence/stitch', { audioCrossfadeSec: 0.15 });
  assert.equal(stitched.runsByShotId[a.shotId].status, 'succeeded');
  const video = await api.request(path + '/video');
  assert.equal(video.status, 200);
  assert.ok((await video.arrayBuffer()).byteLength > 1000);
  const range = await api.request(path + '/video', { headers: { Range: 'bytes=0-15' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 16);
  const { stderr } = await runCommand(ffmpeg, ['-i',join(dir, stitched.session.stitchedVideoPath),'-f','null','-']);
  assert.match(stderr, /Audio: aac.*48000 Hz, stereo/);
  assert.match(stderr, /Video: h264/);
  assert.match(stderr, /Duration: 00:00:16/);
  const clip = join(dir, stitched.runsByShotId[a.shotId].outputVideoPath);
  const original = readFileSync(clip);
  writeFileSync(clip, 'broken MP4');
  const failed = await post('sequence/stitch', {}, 502);
  assert.match(failed.error, /FFmpeg stitch failed: exit \d+/);
  writeFileSync(clip, original);
  await request('/director/shots/' + a.shotId + '/render', 'POST', { confirmed: true });
  const before = await settled();
  assert.equal(before.shots[1].continuityStale, true);
  holdRender = true;
  const count = forms.length;
  await post('sequence/render', { skipDone: false }, 202);
  for (let i = 0; i < 100 && store.shot(a.shotId).status !== 'rendering'; i++) await delay(20);
  const active = store.shot(a.shotId);
  assert.equal(active.status, 'rendering');
  const cancelled = await post('sequence/cancel');
  assert.equal(interrupt, 1);
  assert.equal(cancelled.session.sequenceStatus, 'cancelled');
  assert.equal(cancelled.shots[0].status, 'ref2va_ready');
  assert.equal(cancelled.shots[0].runId, before.shots[0].runId);
  assert.equal(cancelled.runsByShotId[a.shotId].status, 'succeeded');
  assert.equal(lab.runs.get(active.runId!).status, 'failed');
  assert.equal(forms.length, count + 1);
  await delay(20);
  store.update({ ...store.session(id), sequenceStatus: 'rendering' });
  store.save({ ...active, runId: null });
  await post('sequence/cancel');
  assert.equal(store.session(id).sequenceStatus, 'cancelled');
  assert.equal(store.shot(a.shotId).status, 'ref2va_ready');
  assert.equal(interrupt, 1);
});

test('cancellation stops subsequent calls and truncated plans preserve the current storyboard', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'director-cancel-'));
  t.after(() => rmSync(dir, { recursive: true }));
  settingsStore(dir).update({ openrouter: { apiKey: 'mock' } });
  const gate = Promise.withResolvers<void>();
  const store = directorStore(dir);
  const item = labStore(dir).upsert({ fileName: 'queue.safetensors', rating: 'good' });
  const id = store.create({ title: 'Original', model: null, params: {} }, []);
  const root = '/director/sessions/' + id;
  let calls = 0;
  const api = v2Routes(dir, async () => {
    calls++;
    await gate.promise;
    return Response.json({ choices: [{ finish_reason: 'length', message: { content: '{' } }] });
  });
  const post = (path: string, data = {}) => api.request(root + path, { method: 'POST', body: JSON.stringify(data) });
  assert.equal((await post('/shots')).status, 200);
  for (const [qualityPreset, width, height] of [['portrait_standard', 480, 832], ['portrait_hd', 736, 1280]] as const) {
    const quality = await api.request(root + '/shots/quality', { method: 'PUT', body: JSON.stringify({ qualityPreset }) });
    assert.equal(quality.status, 200);
    const shots = store.shots(id);
    assert.equal(shots.length, 2);
    assert.ok(shots.every(s => s.qualityPreset === qualityPreset && s.width === width && s.height === height));
  }
  const rows = store.shots(id);
  for (const s of rows) store.save({ ...s, loraId: item.id, shotScript: 'Walk' });
  assert.equal((await post('/sequence/expand')).status, 202);
  assert.equal((await post('/shots')).status, 409);
  await post('/sequence/cancel');
  gate.resolve();
  for (let n = 0; n < 40 && store.session(id).sequenceStatus === 'expanding'; n++) await delay(20);
  assert.equal(store.session(id).sequenceStatus, 'cancelled');
  assert.equal(calls, 1);
  const res = await post('/sequence/plan', { premise: 'Another walk' });
  assert.equal(res.status, 502);
  assert.match(store.session(id).sequenceError ?? '', /length/);
  assert.deepEqual(store.shots(id).map(s => s.shotId), rows.map(s => s.shotId));
});
