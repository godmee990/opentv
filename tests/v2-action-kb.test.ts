import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { auditStore } from '../server/v2/llm-audit-store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { promptStore } from '../server/v2/prompt-registry.ts';
import { parseGallery } from '../server/v2/action-gallery.ts';
import type { ActionProgress, ActionPose } from '../shared/v2/actions.ts';

const rows = ['P001', 'P002', 'P003', 'P004'].flatMap(code => ['front', 'side'].map(angle => {
  const id = 'pair60_' + code + '_' + angle;
  return { id, 体系: '双人缠绵', 姿势编号: code, 分类: '立位', 姿势名称: '双人', 角度: angle,
    缩略图: 'thumbs/' + id + '.jpg', 原图: 'img/' + id + '.png' };
}));
const output = { englishCategory: 'Standing', englishTitle: 'Knee lift', professionalTerms: ['knee lift', 'medium shot'],
  stagingGuidanceEn: 'Use side view', stagingGuidanceZh: '侧面', searchAliases: ['supported lift'] };

test('gallery restricts paths and ignores other systems', () => {
  assert.equal(parseGallery([...rows, { 体系: 'other' }]).length, rows.length);
  assert.throws(() => parseGallery([{ ...rows[0], 原图: '../settings.json' }]));
});

test('sync, audited pilot, retry, bindings, context and lab handoff', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'actions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let downloads = 0;
  const calls: string[] = [];
  let mode = '403';
  const app = v2Routes(dir, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('pose-zh.json')) return Response.json(rows);
    if (path.endsWith('completions')) {
      const request = JSON.parse(String(init?.body));
      calls.push(request.messages[0].content);
      assert.equal(request.model, 'mock/vision');
      assert.equal(request.messages[1].content.filter((v: { type: string }) => v.type === 'image_url').length, 2);
      if (mode === '403') return Response.json({ error: { message: 'Denied' } }, { status: 403 });
      if (mode === 'refused') return Response.json({ choices: [{ message: { refusal: 'Unavailable' } }] });
      return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
    }
    downloads++;
    return new Response(Buffer.from(path.endsWith('jpg') ? 'ffd80000000000000000ffd9' : '89504e4749454e4400000000', 'hex'));
  });
  async function request(path: string, method = 'GET', input?: unknown) {
    const response = await app.request('/actions/' + path, { method, body: JSON.stringify(input) });
    assert.ok(response.ok, path + ' ' + response.status);
    return response.json();
  }
  async function job(path: string, input?: unknown) {
    await request(path, 'POST', input);
    for (let i = 0; i < 200; i++) {
      const state: ActionProgress = await request('progress');
      if (!state.running) return state;
      await delay(5);
    }
    throw new Error('Job timeout');
  }
  assert.equal((await job('crawl')).completed, 8);
  await job('crawl');
  assert.equal(downloads, 16);
  const image = 'images/' + rows[0].id + '/lab';
  assert.equal((await request(image, 'POST')).id, (await request(image, 'POST')).id);
  const lab = labStore(dir);
  assert.equal(lab.assets.list().length, 1);
  assert.match((await job('enrich')).error!, /missing/);
  settingsStore(dir).update({ openrouter: { apiKey: 'synthetic', sensitiveModel: 'mock/vision' } });
  const slot = 'v2.action_kb.vision_translate';
  promptStore(dir).update(slot, 'Prompt override');
  const denied = await job('enrich');
  assert.equal(denied.error, 'HTTP 403 Denied');
  const audit = auditStore(dir).get(denied.traceId!)!;
  assert.equal(audit.promptSlotId, slot);
  assert.equal(audit.entryPoint, 'action_kb.vision_translate');
  assert.deepEqual(calls, ['Prompt override']);
  assert.equal((await request('poses'))[0].englishTitle, 'Face-to-face single knee lift');
  mode = 'refused';
  assert.match((await job('enrich')).error!, /Unavailable/);
  assert.equal(calls.length, 2);
  mode = 'ok';
  assert.equal((await job('enrich')).completed, 4);
  await job('enrich');
  assert.equal(calls.length, 6);
  const poseId = 'pair60_P001';
  await job('enrich', { poseId });
  assert.equal(calls.length, 7);
  const a = lab.upsert({ fileName: 'knee_lift.safetensors', rating: 'excellent' });
  lab.upsert({ fileName: 'unrelated', usageGuide: 'medium shot' });
  const b = lab.upsert({ fileName: 'test', rating: 'excellent', usageGuide: 'supported lift' });
  assert.equal((await request('match-loras', 'POST')).bindings, 8);
  const path = 'poses/' + poseId;
  const first: ActionPose = (await request('poses'))[0];
  assert.ok(first.bindings[0].matchScore > first.bindings[1].matchScore);
  assert.deepEqual(first.bindings[0].matchedTerms, ['knee lift']);
  await request(path + '/bindings', 'POST', { loraId: a.id, recommendedStrength: 0.7 });
  await request(path + '/bindings/' + b.id, 'DELETE');
  await request(path, 'PUT', { englishTitle: 'My pose' });
  await job('crawl');
  await request('match-loras', 'POST');
  const context = await request('director-context?rating=adult&q=My%20pose');
  assert.equal(context.poses.length, 1);
  const [pose] = context.poses;
  assert.equal(pose.bindings.length, 1);
  assert.equal(pose.bindings[0].matchSource, 'manual');
  assert.equal(pose.bindings[0].recommendedStrength, 0.7);
  assert.deepEqual(pose.professionalTerms, output.professionalTerms);
  assert.equal(pose.imageIds.length, 2);
  await request(path + '/bindings/' + a.id, 'DELETE');
  assert.equal((await request('poses'))[0].bindings.length, 0);
});
