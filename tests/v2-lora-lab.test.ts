import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { buildRef2vaManifest } from '../shared/v2/lab.ts';

test('LoRA Lab retains references and edits, audits multimodal expansion and reuses a confirmed shot', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'v2-lab-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const settings = settingsStore(dir);
  const config = settings.update({ openrouter: { apiKey: 'fixture-private', defaultModel: 'standard' } });
  const forms: FormData[] = [];
  const calls: { model: string; messages: { content: unknown }[] }[] = [];
  let completion = () => Response.json({ choices: [{ message: { content: 'expanded' } }] });
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/ref2va') return Response.json({ origin: config.localH3.comfyUrl });
    if (path === '/models/loras') return Response.json(['A.safetensors', 'B.safetensors']);
    if (path.endsWith('/chat/completions')) {
      calls.push(JSON.parse(String(init?.body)));
      return completion();
    }
    if (path.endsWith('/result.mp4')) return new Response('0000ftypmock');
    const id = path.split('/').at(-1);
    if (init?.body instanceof FormData) {
      forms.push(init.body);
      return Response.json({ id, prompt_id: 'job' }, { status: 202 });
    }
    return Response.json({ id, prompt_id: 'job', url: path + '/result.mp4' });
  };
  let api = v2Routes(dir, send);
  async function request(path: string, method = 'GET', data?: unknown) {
    const res = await api.request(path, { method, body: data instanceof FormData ? data : JSON.stringify(data) });
    const result = await res.json();
    assert.ok(res.ok, path + ' ' + JSON.stringify(result));
    return result;
  }
  const item = await request('/loras', 'POST', { fileName: 'A.safetensors' });
  assert.equal(item.defaultStrength, 1);
  await request('/loras/' + item.id, 'PUT', { tags: ['blue'], notes: 'vivid', rating: 'good', triggerWords: 'azure' });
  assert.equal((await request('/loras/sync', 'POST')).count, 2);
  await request('/loras/sync', 'POST');
  assert.equal((await request('/loras')).length, 2);
  const [match] = await request('/loras?q=AZURE&tag=blue&rating=good');
  assert.equal(match.id, item.id);
  assert.equal(match.sourceStatus, 'synced');
  assert.equal(match.notes, 'vivid');
  async function upload(slotRole: string) {
    const form = new FormData();
    form.set('file', new File([slotRole], slotRole === 'other' ? 'clip.mp4' : 'same.png'));
    form.set('slotRole', slotRole);
    return request('/assets', 'POST', form);
  }
  const video = await upload('other');
  const female = await upload('female');
  const male = await upload('male');
  await request('/assets/' + video.id, 'PUT', { enabledByDefault: false, label: 'Motion' });
  api = v2Routes(dir, send);
  const assets = await request('/assets');
  assert.equal(assets[2].enabledByDefault, false);
  assert.deepEqual(buildRef2vaManifest(assets).map(a => [a.slotRole, a.refTag]),
    [['male', '<Picture 1>'], ['female', '<Picture 2>'], ['other', '<Video 1>']]);
  assert.equal(await (await api.request('/assets/' + male.id + '/file')).text(), 'male');
  const shot = { loraId: item.id, assetIds: [video.id, female.id, male.id], userDraft: 'Dawn' };
  const expand = (extra = {}) => request('/lora-test/expand', 'POST', { ...shot, ...extra });
  await request('/prompts/v2.ref2va.standard', 'PUT', { customText: 'custom system' });
  await request('/prompts/v2.ref2va.sensitive_framing', 'PUT', { customText: 'custom framing' });
  const result = await expand();
  assert.equal(result.expandedPrompt, 'expanded');
  assert.equal(calls[0].messages[0].content, 'custom system');
  const content = JSON.stringify(calls[0].messages[1]);
  assert.match(content, /azure.*vivid.*<Picture 1>.*<Picture 2>.*<Video 1>/);
  assert.match(content, /data:image\/png;base64,bWFsZQ==/);
  const log = await request('/llm-logs/' + result.traceId);
  assert.doesNotMatch(JSON.stringify(log), /base64|bWFsZQ|fixture-private/);
  assert.deepEqual(log.messages[1].attachments[0],
    { kind: 'image', name: 'same.png', refTag: '<Picture 1>', mimeType: 'image/png', byteSize: 4 });
  const sensitive = { contentMode: 'sensitive' };
  assert.equal((await expand(sensitive)).usedFallbackFromEmptySensitiveModel, true);
  assert.equal(calls[1].model, 'standard');
  assert.equal(calls[1].messages[0].content, 'custom system\n\ncustom framing');
  settings.update({ openrouter: { sensitiveModel: 'alternate' } });
  assert.equal((await expand(sensitive)).modelUsed, 'alternate');
  assert.equal(calls[2].model, 'alternate');
  completion = () => Response.json({ error: { message: 'denied fixture-private' } }, { status: 403 });
  const denied = await expand({ ...sensitive, modelOverride: 'retry' });
  assert.equal(denied.httpStatus, 403);
  assert.equal(denied.modelUsed, 'retry');
  assert.doesNotMatch(JSON.stringify(denied), /fixture-private/);
  assert.equal((await request('/llm-logs/' + denied.traceId)).status, 'error');
  completion = () => Response.json({ choices: [{ message: { refusal: 'No' } }] });
  assert.equal((await expand()).status, 'refused');
  completion = () => Response.json({ choices: [{ message: { content: ' ' } }] });
  assert.equal((await expand()).status, 'error');
  const count = calls.length;
  const input = { ...shot, finalPrompt: 'edited', seed: 12, loraStrength: 0.8, width: 1280, height: 736,
    durationSec: 5, llmTraceId: result.traceId, prompt_provider: 'other' };
  const run = await request('/lora-test/render', 'POST', input);
  assert.equal(run.status, 'running', run.error);
  assert.equal(run.h3JobId, 'job');
  assert.equal(run.llmTraceId, result.traceId);
  assert.equal(JSON.parse(run.h3PayloadSummaryJson).prompt_provider, 'none');
  const form = forms[0];
  assert.equal(form.get('prompt'), 'edited');
  assert.equal(form.get('prompt_provider'), 'none');
  assert.deepEqual(JSON.parse(String(form.get('settings'))), { width: 1280, height: 736, duration: 5, seed: 12 });
  assert.deepEqual(JSON.parse(String(form.get('loras'))), [{ name: 'A.safetensors', strength: 0.8 }]);
  const { references } = JSON.parse(String(form.get('references_json')));
  for (const [i, ref] of references.entries()) {
    const file = form.get(ref.file);
    assert.ok(file instanceof File);
    assert.equal(await file.text(), ['male', 'female', 'other'][i]);
  }
  const path = '/lora-test/runs/' + run.runId;
  assert.equal((await request(path)).status, 'succeeded');
  assert.equal(await (await api.request(path + '/video')).text(), '0000ftypmock');
  await request(path, 'PUT', { rating: 'excellent', notes: 'keep' });
  assert.equal((await request('/lora-test/runs?rating=excellent&status=succeeded&loraId=' + item.id))[0].notes, 'keep');
  const next = await request('/lora-test/render', 'POST', { ...input, loraStrength: 1.2, reusedPromptFromRunId: run.runId });
  assert.equal(next.reusedPromptFromRunId, run.runId);
  assert.equal(next.seed, run.seed);
  assert.equal(JSON.parse(String(forms[1].get('loras')))[0].strength, 1.2);
  assert.equal(calls.length, count);
  await request(path, 'DELETE');
  assert.equal((await api.request(path)).status, 404);
  await request('/assets/' + video.id, 'DELETE');
  assert.equal((await request('/assets')).length, 2);
  await request('/loras/' + item.id, 'DELETE');
  assert.equal((await request('/loras')).length, 1);
});
