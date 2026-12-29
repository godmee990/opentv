import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { v2Routes } from '../server/v2/routes.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { auditStore } from '../server/v2/llm-audit-store.ts';

const card = {
  summaryZh: 'A', summaryEn: 'Arc shot', cameraAnglesZh: [], cameraAnglesEn: ['overhead arc'],
  actionVocabZh: [], actionVocabEn: ['glide'], pacingBeatsZh: [], pacingBeatsEn: ['pause'],
  soundCuesEn: ['wind'], pitfallsZh: [], pitfallsEn: ['blur'], recommendedStrength: 0.75,
};
const endpoint = '/loras/extract-cards';
function fixture(t: TestContext, send: typeof fetch) {
  const dir = mkdtempSync(join(tmpdir(), 'v2-cards-'));
  t.after(() => rmSync(dir, { recursive: true }));
  settingsStore(dir).update({ openrouter: { apiKey: 'fixture', sensitiveModel: 'mock-rated' } });
  const api = v2Routes(dir, send);
  const lab = labStore(dir);
  function install(name: string) {
    const item = lab.upsert({ fileName: name, triggerWords: 'turn', tags: ['dance'] });
    return lab.loras.save(item.id, { ...item, installStatus: 'installed' });
  }
  async function request(path: string, method = 'GET', body?: unknown) {
    const res = await api.request(path, { method, body: JSON.stringify(body) });
    const data = await res.json();
    assert.ok(res.ok, path + JSON.stringify(data));
    return data;
  }
  async function wait() {
    for (let i = 0; i < 100; i++) {
      const job = await request(endpoint + '-status');
      if (job.status !== 'running') return job;
      await delay(10);
    }
    assert.fail('Timed out waiting for extraction');
  }
  return { request, install, wait, dir };
}

test('registered performance cards persist, protect edits, and reach both audited director calls only when enabled', async t => {
  const { request, install, dir, wait } = fixture(t, async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(card) } }] }));
  const { id } = install('arc');
  const slot = 'v2.lora_kb.extract_profile_card';
  await request('/prompts/' + slot, 'PUT', { customText: 'Extract dance cues' });
  const result = await request(endpoint, 'POST', { loraId: id });
  assert.equal(result.performanceCard.status, 'ready');
  const log = await request('/llm-logs/' + result.performanceCard.traceId);
  assert.equal(log.entryPoint, 'lora_kb.extract_card');
  assert.equal(log.model, 'mock-rated');
  assert.equal(log.promptSlotId, slot);
  assert.equal(log.messages[0].text, 'Extract dance cues');
  assert.match(log.messages[1].text, /turn/);
  await request('/loras/' + id + '/card', 'PUT', { summaryEn: 'manual cue' });
  assert.equal(auditStore(dir).run(db => db.prepare('SELECT manual_override FROM v2_lora_cards WHERE lora_id=?').get(id)?.manual_override), 1);
  await request(endpoint, 'POST', {});
  assert.equal((await wait()).total, 0);
  assert.equal((await request('/loras'))[0].performanceCard.summaryEn, 'manual cue');
  const root = '/director-studio/sessions';
  const { session, shots: [shot] } = await request(root, 'POST', {});
  assert.equal(shot.useLoraCard, true);
  const sessionPath = root + '/' + session.sessionId;
  const target = '/director-studio/shots/' + shot.shotId;
  for (const useLoraCard of [true, false]) {
    await request(target, 'PUT', { loraId: id, shotScript: 'spin', useLoraCard });
    const detail = await request(sessionPath);
    assert.equal(detail.shots[0].performanceCard.summaryEn, 'manual cue');
    for (const path of [sessionPath + '/chat', target + '/expand']) {
      const reply = await request(path, 'POST', { message: 'spin' });
      const record = await request('/llm-logs/' + reply.traceId);
      const text = record.messages.at(-1).text;
      assert.equal(text.includes('LoRA Performance Card'), useLoraCard);
      assert.equal(text.includes('manual cue'), useLoraCard);
    }
  }
  await request(endpoint, 'POST', { force: true, scope: 'installed' });
  assert.equal((await wait()).succeeded, 1);
  assert.equal((await request('/loras'))[0].performanceCard.manualOverride, false);
});

test('a forbidden pilot stops billable extraction before fan-out', async t => {
  let calls = 0;
  const { request, install, wait } = fixture(t, async () => {
    calls++;
    return new Response('{}', { status: 403 });
  });
  for (let i = 0; i < 6; i++) install(String(i));
  await request(endpoint, 'POST', {});
  const job = await wait();
  assert.equal(job.status, 'stopped');
  assert.equal(job.total, 6);
  assert.equal(job.failed, 1);
  assert.equal(calls, 1);
  assert.match(job.error, /403/);
});
