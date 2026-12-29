import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { runCommand } from '../server/child-processes.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { actionStore } from '../server/v2/action-store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import type { Batch } from '../shared/v2/batch-eval.ts';

test('both passes use fixed references, audited drafts and serial renders with recoverable failures', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'eval-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settings = settingsStore(dir).update({ openrouter: { apiKey: 'fixture-only' } });
  const { assets, upsert, loras } = labStore(dir);
  const ids = ['a', 'b', 'c'].map(name => {
    const item = upsert({ fileName: name + '.safetensors', triggerWords: 'pivot' });
    loras.save(item.id, { ...item, installStatus: 'installed' });
    return item.id;
  });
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
  let denied = false;
  let active = 0;
  let peak = 0;
  const prompts: string[] = [];
  const forms: FormData[] = [];
  const api = v2Routes(dir, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/chat/completions')) {
      prompts.push(JSON.parse(String(init?.body)).messages[1].content);
      if (denied) return Response.json({ error: { message: 'Forbidden' } }, { status: 403 });
      return Response.json({ choices: [{ message: { content: '{"draftZh":"Turn","draftEn":"Turn"}' } }] });
    }
    if (path === '/api/ref2va') return Response.json({ origin: settings.localH3.comfyUrl });
    if (path.endsWith('/result.mp4')) return new Response(ffmpeg ? new Uint8Array(readFileSync(video)) : '0000ftypmock');
    const id = path.split('/').at(-1);
    if (init?.body instanceof FormData) {
      forms.push(init.body);
      peak = Math.max(peak, ++active);
      await delay(100);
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
  await request('/' + a.batchId + '/prepare', {});
  const draft = (await wait(a.batchId, b => b.status === 'ready')).items[0];
  assert.doesNotMatch(draft.ref2vaPromptEn, /<Picture 3>/);
  assert.equal((await (await api.request('/llm-logs/' + draft.draftTraceId)).json()).promptSlotId, 'v2.batch_eval.draft_from_card');
  const b = await request('', { mode: 'with_action', loraIds: ids, seed: 47 });
  const path = '/' + b.batchId;
  await request(path + '/prepare', {});
  const ready = await wait(b.batchId, b => b.status === 'ready');
  assert.match(ready.items[0].ref2vaPromptEn, /<Picture 3>/);
  assert.match(prompts[3], /<Picture 3>/);
  await request(path + '/start', {});
  await request(path + '/pause', {});
  await request(path + '/items/' + b.items[2].itemId + '/skip', {});
  await wait(b.batchId, b => b.items[0].status === 'failed');
  assert.equal(forms.length, 1);
  await request(path + '/items/' + b.items[0].itemId + '/retry', {});
  await request(path + '/start', {});
  const completed = await wait(b.batchId, b => b.status === 'completed');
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
});
