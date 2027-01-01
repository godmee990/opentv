import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { decideContentRating } from '../server/agents/adult-decision.ts';
import { auditStore } from '../server/v2/llm-audit-store.ts';
import { settingsStore } from '../server/v2/settings.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'decision-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const reply = (content: string, finish_reason = 'stop') => Response.json({ choices: [{ message: { content }, finish_reason }] });

test('Gemini decisions, safety blocks and infrastructure errors are audited once per request', async t => {
  const dir = fixture(t);
  const audit = auditStore(dir);
  assert.equal(await decideContentRating('scene', undefined, async () => assert.fail(), dir), 'normal');
  assert.equal(audit.list({}).items[0].status, 'error');
  settingsStore(dir).update({ openrouter: { apiKey: 'fixture-key', defaultModel: 'google/Gemini-test' } });
  const cases: [string, () => Response][] = [
    ['adult', () => reply('{"rating":"adult"}')],
    ['normal', () => reply('{"rating":"normal","reason":"no NSFW or 敏感内容"}')],
    ['adult', () => new Response('', { status: 403 })],
    ...['content_filter', 'SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'IMAGE_SAFETY'].map(
      reason => ['adult', () => reply('', reason)] as [string, () => Response]),
    ...['NSFW', 'This is an adult request', '成人向', '该剧本属于成人向', "I can't fulfill this", 'I cannot assist', '无法处理此请求'].map(
      text => ['adult', () => reply(text)] as [string, () => Response]),
    ['normal', () => reply('not adult')],
    ['normal', () => { throw new DOMException('Timed out', 'TimeoutError'); }],
    ['normal', () => { throw new TypeError('ECONNREFUSED'); }],
  ];
  for (const status of [400, 422, 451, 401, 429, 500, 502, 503]) {
    cases.push([status === 400 || status === 422 || status === 451 ? 'adult' : 'normal',
      () => new Response('Blocked by safety policy', { status })]);
  }
  for (const [expected, response] of cases) {
    const rating = await decideContentRating('scene', undefined, async () => response(), dir);
    assert.equal(rating, expected, String(response));
  }
  const rows = audit.list({ entryPoint: 'agent.content_decision', model: 'google/Gemini-test' }).items;
  assert.equal(rows.length, cases.length);
  assert.ok(rows.some(row => row.httpStatus === 403));
  assert.equal(rows.filter(row => row.status === 'refused').length, 5);
});

test('cancelling a decision stops the upstream request and cancels the turn', async t => {
  const dir = fixture(t);
  settingsStore(dir).update({ openrouter: { apiKey: 'fixture-key' } });
  const controller = new AbortController();
  await assert.rejects(decideContentRating('scene', controller.signal, async (_, init) => {
    controller.abort();
    init?.signal?.throwIfAborted();
    return reply('{"rating":"adult"}');
  }, dir), { name: 'AbortError' });
  assert.equal(auditStore(dir).list({}).items[0].status, 'error');
});
