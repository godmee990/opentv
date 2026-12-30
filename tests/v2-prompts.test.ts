import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildOptimizeSystemPrompt } from '../server/prompt-optimizer.ts';
import { buildScreenwritingSystemPrompt } from '../server/remake/creative-sop.ts';
import { definitions, edges, stages, withPromptDirectory } from '../server/v2/prompt-registry.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { settingsStore } from '../server/v2/settings.ts';
import type { PromptInventory } from '../shared/v2/prompts.ts';

test('all prompt slots have provenance, contracts and a stage reachable from user input', () => {
  const seen = new Set(['user_input']);
  for (const id of seen) for (const edge of edges) if (edge.from === id) seen.add(edge.to);
  assert.deepEqual(seen, new Set(stages.map(stage => stage.id)));
  for (const name of ['sequence_plan','sequence_expand','continuity_polish']) {
    const slot = definitions.get('v2.director.' + name);
    assert.equal(slot?.group, 'v2_sensitive');
    assert.equal(slot?.stageId, 'rated_director');
  }
  const slots = Array.from(definitions.values());
  assert.equal(new Set(slots.map(slot => slot.slotId)).size, slots.length);
  assert.equal(slots.filter(slot => slot.group === 'opentv_original').length, 159);
  for (const slot of slots) {
    assert.ok(seen.has(slot.stageId) && slot.inputs.length && slot.triggerEntryPoints.length, slot.slotId);
    for (const field of Object.values(slot)) if (typeof field === 'string') assert.ok(field.trim(), slot.slotId);
    assert.ok(slot.outputContractEn && slot.impactWarningEn && slot.purposeZh);
  }
});

test('RefPack files retain the exact 089bfbcf UTF-8 bytes', () => {
  for (const [name, hash] of [
    ['standard', 'bddd2dd83a67b8e59c98313863483819c45b0aeabd9c8048f8360a8f0b89cc2c'],
    ['replacement', '9695ffd22c43273ca048ed133f123245d82ae57292bc9f3a8670af4a74688aa8'],
  ]) {
    const slot = definitions.get('v2.ref2va.' + name)!;
    assert.match(slot.sourceRef, /089bfbcf036aeaceaef2d1130b6706aa923cfc42/);
    assert.match(slot.baselineText, /^You write MiniMax-H3/);
    assert.match(slot.baselineText, /six-section/);
    assert.equal(createHash('sha256').update(slot.baselineText).digest('hex'), hash);
  }
});

test('stored prompts reach original builders, OpenRouter and the filtered audit log', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'director-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  settingsStore(dir).update({ openrouter: { apiKey: 'synthetic-credential' } });
  let sent = '';
  const api = v2Routes(dir, async (_, init) => {
    const body = JSON.parse(String(init?.body));
    sent = body.messages.find((message: { role: string }) => message.role === 'system').content;
    return Response.json({ choices: [{ message: { content: 'Example result' } }] });
  });
  const request = (path: string, method: string, body?: unknown) =>
    api.request('/prompts/' + path, { method, body: JSON.stringify(body) });
  const id = 'opentv.optimize.text.en';
  const original = () => buildOptimizeSystemPrompt({ nodeType: 'text', prompt: 'Sunrise' });
  const before = original();
  assert.equal((await request(id, 'PUT', { customText: '  ' })).status, 400);
  assert.equal((await request('missing/test', 'POST')).status, 404);
  assert.equal((await request(id + '/preview', 'POST', { variables: [] })).status, 400);
  const customText = '  Keep this line.\n{{extraContext}}  ';
  const saved = await (await request(id, 'PUT', { customText, note: 'test' })).json();
  assert.equal(saved.activeText, customText);
  assert.equal(saved.note, 'test');
  assert.equal(withPromptDirectory(dir, original), '  Keep this line.\n  ');
  assert.equal(original(), before);
  const rule = await (await request('opentv.agent.summary/preview', 'POST', {
    variables: { instruction: 'Reply in English.' },
  })).json();
  assert.equal(rule.injectedSuffix, '\nReply in English.');
  assert.equal(rule.effectivePrompt, rule.activeText + rule.injectedSuffix);
  const sample = { variables: { extraContext: '$& {{literal}}' } };
  const expected = '  Keep this line.\n$& {{literal}}  ';
  const preview = await (await request(id + '/preview', 'POST', sample)).json();
  assert.equal(preview.effectivePrompt, expected);
  const result = await (await request(id + '/test', 'POST', sample)).json();
  assert.equal(result.status, 'ok');
  assert.equal(sent, expected);
  const logs = await (await api.request('/llm-logs?promptSlotId=' + id)).json();
  assert.equal(logs.items[0].traceId, result.traceId);
  const detail = await (await api.request('/llm-logs/' + result.traceId)).json();
  assert.equal(detail.promptSlotId, id);
  assert.equal(detail.entryPoint, 'director.prompt_test');
  assert.deepEqual(detail.messages[0], { role: 'system', text: expected });
  const inventory: PromptInventory = await (await v2Routes(dir).request('/prompts')).json();
  assert.equal(inventory.slots.find(slot => slot.slotId === id)?.recentCallCount, 1);
  await request(id + '/reset', 'POST');
  assert.equal(withPromptDirectory(dir, original), before);
  const draft = () => buildScreenwritingSystemPrompt({
    liveAction: false, shotCount: 4, targetCharCount: 2, aspectRatio: '9:16',
  });
  const baseline = draft();
  await request('opentv.screenwriting.fixed', 'PUT', { customText: 'Use exactly {{count}} cuts.' });
  assert.match(withPromptDirectory(dir, draft), /Use exactly 4 cuts\./);
  await request('opentv.screenwriting.fixed/reset', 'POST');
  assert.equal(withPromptDirectory(dir, draft), baseline);
});
