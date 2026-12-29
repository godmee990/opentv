import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { runCommand } from '../server/child-processes.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { actionStore } from '../server/v2/action-store.ts';
import { saveCard } from '../server/v2/card-store.ts';
import { batchStore } from '../server/v2/batch-store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { batchProgress, itemProgress, type Batch } from '../shared/v2/batch-eval.ts';

test('batch rows map preparation, installation, rendering and terminal states to progress', () => {
  for (const [status, value] of Object.entries({
    pending: 0, preparing: 25, prepared: 50, installing: 55, rendering: 65, succeeded: 100, failed: 100, skipped: 0,
  })) assert.equal(itemProgress({ status: status as Batch['items'][number]['status'] }), value);
  for (const percent of [0, 50, 100]) {
    assert.equal(itemProgress({ status: 'installing', downloadPercent: percent }), 55 + percent / 10);
    assert.equal(itemProgress({ status: 'rendering', run: { createdAt: '', progressPercent: percent } }), 65 + percent * 0.3);
  }
});

test('both passes use fixed references, audited drafts and serial renders with recoverable failures', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'eval-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settings = settingsStore(dir).update({ openrouter: { apiKey: 'fixture-only', sensitiveModel: 'fixture-director' } });
  const { assets, upsert, loras } = labStore(dir);
  const ids = ['a', 'b', 'c'].map(name => {
    const item = upsert({ fileName: name + '.safetensors', triggerWords: 'pivot',
      usageGuide: 'Pan left [advert](https://example.org)\nSubscribe to riotmodels\nhttps://example.org', notes: 'note'.repeat(300) });
    loras.save(item.id, { ...item, installStatus: 'installed' });
    return item.id;
  });
  saveCard(dir, ids[0], { summaryZh: '', summaryEn: 'Track right', recommendedStrength: null,
    cameraAnglesZh: [], cameraAnglesEn: [], actionVocabZh: [], actionVocabEn: [], pacingBeatsZh: [], pacingBeatsEn: [],
    soundCuesEn: [], pitfallsZh: [], pitfallsEn: [] }, null, true);
  writeFileSync(join(dir, 'sample.png'), 'image');
  for (const slotRole of ['male', 'female'] as const) {
    assets.save(slotRole, { id: slotRole, slotRole, label: slotRole, fileName: 'sample.png', storagePath: 'sample.png',
      enabledByDefault: true, sortOrder: 0, mediaKind: 'image', mimeType: 'image/png', byteSize: 5, createdAt: '' });
  }
  actionStore(dir).run(db => {
    db.exec(`INSERT INTO v2_action_poses(pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en)
      VALUES ('pose','demo','A','demo','demo','Turn','Turn');
      INSERT INTO v2_action_pose_images(image_id,pose_id,angle_en,local_orig_path,download_status)
      VALUES ('angle','pose','front','sample.png','downloaded')`);
    for (const id of ids) db.prepare(`INSERT INTO v2_action_lora_bindings(pose_id,lora_id,matched_terms_json)
      VALUES ('pose',?,'[]')`).run(id);
  });
  const { ffmpeg } = await resolveMediaBinaries();
  const video = join(dir, 'test.mp4');
  if (ffmpeg) await runCommand(ffmpeg, ['-f', 'lavfi', '-i', 'color=blue:s=64x64:d=5', '-pix_fmt', 'yuv420p', video]);
  let incomplete = '';
  let denied = false;
  let hold: Promise<void> | undefined;
  const submitted = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  const prompts: string[] = [];
  const forms: FormData[] = [];
  const api = v2Routes(dir, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/chat/completions')) {
      prompts.push(JSON.parse(String(init?.body)).messages[1].content);
      await hold;
      if (incomplete) return Response.json({ choices: [{ finish_reason: incomplete, message: { content: '{"draftZh":"Turn","draftEn":"T' } }] });
      if (denied) return Response.json({ error: { message: 'Forbidden' } }, { status: 403 });
      return Response.json({ choices: [{ message: { content: '{"draftZh":"Turn","draftEn":"Turn"}' } }] });
    }
    if (path === '/api/ref2va') return Response.json({ origin: settings.localH3.comfyUrl });
    if (path.endsWith('/result.mp4')) return new Response(ffmpeg ? new Uint8Array(readFileSync(video)) : '0000ftypmock');
    const id = path.split('/').at(-1);
    if (init?.body instanceof FormData) {
      forms.push(init.body);
      peak = Math.max(peak, ++active);
      if (hold) submitted.resolve();
      await (hold ?? delay(100));
      active--;
      if (forms.length === 1) return Response.json({ error: 'offline' }, { status: 502 });
    }
    return Response.json({ id, prompt_id: 'job', url: path + '/result.mp4' });
  });
  async function request(path: string, data?: object): Promise<Batch> {
    const response = await api.request('/batch-evals' + path, data ? { method: 'POST', body: JSON.stringify(data) } : {});
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  }
  async function wait(id: string, done: (b: Batch) => boolean) {
    for (let n = 0; n < 250; n++) {
      const b = await request('/' + id);
      if (done(b)) return b;
      await delay(40);
    }
    throw Error('Queue timeout');
  }
  const a = await request('', { loraIds: ids });
  assert.deepEqual([a.mode, a.width, a.height, a.durationSec], ['lora_only', 640, 352, 5]);
  for (const included of [false, true]) {
    const path = '/' + a.batchId;
    const changed = await request(path + '/include-all', { included });
    assert.deepEqual(changed.items.map(i => i.included), [included, included, included]);
    assert.deepEqual((await request(path)).items, changed.items);
  }
  await request('/' + a.batchId + '/prepare', {});
  const draft = (await wait(a.batchId, b => b.status === 'ready')).items[0];
  assert.doesNotMatch(draft.ref2vaPromptEn, /<Picture 3>/);
  const audit = await (await api.request('/llm-logs/' + draft.draftTraceId)).json();
  assert.equal(audit.promptSlotId, 'v2.batch_eval.draft_from_card');
  assert.equal(audit.model, 'fixture-director');
  assert.ok(audit.params.maxTokens >= 4096);
  assert.deepEqual(audit.activeSlotIds, [audit.promptSlotId]);
  assert.match(audit.messages[0].text, /adult-rated cinematography and action director for consenting adults/);
  assert.doesNotMatch(audit.messages[0].text, /Flag any conflict|Do not invent explicit details/);
  assert.match(prompts[0], /Track right/);
  assert.doesNotMatch(prompts[0], /Pan left|note|https|riotmodels/);
  assert.match(prompts[1], /Pan left\nnote/);
  assert.doesNotMatch(prompts[1], /advert|https|riotmodels/);
  assert.ok(prompts[1].slice(prompts[1].indexOf('Pan left')).length <= 800);
  const b = await request('', { mode: 'with_action', loraIds: ids, seed: 47 });
  const path = '/' + b.batchId;
  await request(path + '/prepare', {});
  const ready = await wait(b.batchId, b => b.status === 'ready');
  assert.match(ready.items[0].ref2vaPromptEn, /<Picture 3>/);
  assert.match(prompts[3], /<Picture 3>/);
  await request(path + '/start', {});
  await request(path + '/pause', {});
  await request(path + '/items/' + b.items[2].itemId + '/skip', {});
  const oldRun = (await wait(b.batchId, b => b.items[0].status === 'failed')).items[0].runId;
  assert.ok(oldRun);
  assert.equal(forms.length, 1);
  const retrying = await request(path + '/items/' + b.items[0].itemId + '/retry', {});
  assert.equal(retrying.status, 'running');
  assert.equal(retrying.items[0].status, 'rendering');
  assert.equal(retrying.items[0].runId, null);
  assert.equal(retrying.items[0].error, null);
  const retried = await wait(b.batchId, b => b.items[0].status === 'succeeded');
  assert.ok(retried.items[0].runId);
  assert.notEqual(retried.items[0].runId, oldRun);
  assert.equal(forms.length, 2);
  assert.equal(retried.items[1].status, 'prepared');
  await request(path + '/start', {});
  const completed = await wait(b.batchId, b => b.status === 'completed');
  assert.equal(batchProgress(completed).percent, 100);
  assert.equal(batchProgress(completed).included.length, 2);
  assert.equal(peak, 1);
  assert.equal(forms.length, 3);
  for (const form of forms) {
    assert.equal(form.get('prompt_provider'), 'none');
    assert.equal(JSON.parse(String(form.get('settings'))).seed, 47);
    assert.ok(form.has('ref-2.png'));
  }
  const first = completed.items[0];
  assert.equal(first.frames.length, ffmpeg ? 4 : 0);
  if (ffmpeg) assert.equal((await api.request('/batch-evals/frames/' + first.runId + '/3')).status, 200);
  for (const [rating, tier] of [['excellent', 'S'], ['rejected', 'C']]) {
    const res = await api.request('/loras/' + ids[0], { method: 'PUT', body: JSON.stringify({ rating }) });
    assert.equal((await res.json()).quality.qualityTier, tier);
    assert.equal(loras.get(ids[0]).rating, rating);
  }
  denied = true;
  const blocked = await request('', { loraIds: ids });
  await request('/' + blocked.batchId + '/prepare', {});
  const failed = await wait(blocked.batchId, b => b.status === 'failed');
  assert.equal(prompts.length, 8);
  assert.deepEqual(failed.items.map(i => i.status), ['failed', 'failed', 'pending']);

  denied = false;
  const drafts = await request('', { loraIds: ids });
  const llm = Promise.withResolvers<void>();
  hold = llm.promise;
  await request('/' + drafts.batchId + '/prepare', {});
  const partial = await request('/' + drafts.batchId + '/include-all', { included: false });
  assert.deepEqual(partial.items.map(i => i.included), [true, true, false]);
  await request('/' + drafts.batchId + '/include-all', { included: true });
  const draining = await request('/' + drafts.batchId + '/cancel', {});
  assert.equal(draining.status, 'cancelling');
  assert.equal(draining.items[2].status, 'skipped');
  llm.resolve();
  const stopped = await wait(drafts.batchId, b => b.status === 'cancelled');
  assert.deepEqual(stopped.items.map(i => i.status), ['skipped', 'skipped', 'skipped']);
  assert.equal(prompts.length, 10);

  const h3 = Promise.withResolvers<void>();
  hold = h3.promise;
  await request('/' + a.batchId + '/start', {});
  await Promise.race([submitted.promise, delay(3000, undefined, { ref: false }).then(() => assert.fail('No H3 submission'))]);
  const cancelling = await request('/' + a.batchId + '/cancel', {});
  assert.deepEqual(cancelling.items.map(i => i.status), ['rendering', 'skipped', 'skipped']);
  h3.resolve();
  await wait(a.batchId, b => b.status === 'cancelled');
  assert.equal(forms.length, 4);

  for (const [reason, message] of [['error', 'Upstream stream interrupted (finishReason: error)'],
    ['stop', 'Invalid JSON draft from model']]) {
    incomplete = reason;
    const broken = await request('', { loraIds: [ids[0]] });
    await request('/' + broken.batchId + '/prepare', {});
    assert.equal((await wait(broken.batchId, b => b.status === 'failed')).items[0].error, message);
  }
  incomplete = 'length';
  settingsStore(dir).update({ openrouter: { sensitiveModel: '' } });
  const short = await request('', { loraIds: [ids[0]] });
  await request('/' + short.batchId + '/prepare', {});
  const [item] = (await wait(short.batchId, b => b.status === 'failed')).items;
  assert.match(item.error ?? '', /finishReason: length/);
  const fallback = await (await api.request('/llm-logs/' + item.draftTraceId)).json();
  assert.equal(fallback.model, settings.openrouter.defaultModel);
  incomplete = '';
  const beforeRetry = prompts.length;
  const retryDraft = await request('/' + short.batchId + '/items/' + item.itemId + '/retry', {});
  assert.equal(retryDraft.status, 'preparing');
  assert.equal(retryDraft.items[0].status, 'preparing');
  assert.equal(retryDraft.items[0].error, null);
  assert.equal(retryDraft.items[0].draftTraceId, null);
  assert.equal(retryDraft.items[0].expandTraceId, null);
  assert.equal(batchProgress(retryDraft).percent, 50);
  const fresh = (await wait(short.batchId, b => b.status === 'ready')).items[0];
  assert.equal(prompts.length, beforeRetry + 1);
  assert.equal(fresh.status, 'prepared');
  assert.ok(fresh.ref2vaPromptEn);
  assert.ok(fresh.draftTraceId);
  assert.notEqual(fresh.draftTraceId, item.draftTraceId);
  const trace = await (await api.request('/llm-logs/' + fresh.draftTraceId)).json();
  assert.equal(trace.model, settings.openrouter.defaultModel);
  assert.equal(trace.status, 'ok');

  const stale = await request('', { loraIds: [ids[0], ids[1]] });
  const store = batchStore(dir);
  for (const row of stale.items) store.save({ ...row, draftTraceId: 'old', expandTraceId: 'old', error: 'old' });
  const retryOne = await request('/' + stale.batchId + '/items/' + stale.items[0].itemId + '/retry', {});
  assert.equal(retryOne.items[0].status, 'preparing');
  assert.equal(retryOne.items[0].draftTraceId, null);
  const afterOne = await wait(stale.batchId, b => b.status === 'ready');
  assert.equal(afterOne.items[1].status, 'pending');
  const reset = (await request('/' + stale.batchId + '/prepare', {})).items[1];
  assert.deepEqual([reset.status, reset.draftTraceId, reset.expandTraceId, reset.error], ['preparing', null, null, null]);
  await wait(stale.batchId, b => b.status === 'ready');
});
