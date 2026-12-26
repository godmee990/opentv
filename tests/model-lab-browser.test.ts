import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { getEnvironmentData } from 'node:worker_threads';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { browserTestConfig, resolveChromeBinary } from './helpers/browser.ts';
import type { LabRequest } from '../shared/model-lab.ts';

test('model lab streams text, switches models, saves a preset and recovers interrupted turns', async t => {
  const executablePath = resolveChromeBinary();
  const webDistDir = String(getEnvironmentData('production-web') ?? 'web/dist');
  if (!executablePath || !existsSync(join(webDistDir, 'index.html'))) return t.skip('Requires Chrome and web build');
  const dir = await mkdtemp(join(tmpdir(), 'lab-browser-'));
  const fixture = manageOpenDesignFixture(t, dir);
  fixture.setEnvironment({ HOME: dir, USERPROFILE: dir, TMP: dir, TEMP: dir, OPENTV_HOME: dir, OPENTV_TELEMETRY: '0',
    OPENTV_PROJECTS_DIR: dir, OPENTV_PI_AGENT: '0', CLAUDE_CONFIG_DIR: dir });
  const requests: LabRequest[] = [];
  let aborted = false;
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
    if (String(url) === 'https://openrouter.ai/api/v1/models') return Response.json({
      data: ['acme/alpha:free', 'other/beta'].map((id, i) => ({
        id, name: i ? 'Beta' : 'Alpha', context_length: 65536,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        pricing: { prompt: i ? '0.000001' : '0', completion: i ? '0.000002' : '0' },
        supported_parameters: i ? ['temperature', 'reasoning'] : ['temperature', 'top_p', 'max_tokens', 'reasoning'],
        reasoning: { mandatory: !!i, supported_efforts: ['high', 'minimal', 'medium'] },
      })),
    });
    if (String(url) !== 'https://openrouter.ai/api/v1/chat/completions') {
      if (String(url).startsWith('http://127.0.0.1:')) return original(url, init);
      return new Response(null, { status: 503 });
    }
    const body = JSON.parse(String(init.body));
    requests.push(body);
    const text = body.messages.at(-1).content;
    if (text === 'permission') return Response.json({ error: { code: 403, message: 'PRIVATE',
      metadata: { limit_source: 'openrouter_key_limit', raw: 'PRIVATE' } } }, { status: 403 });
    if (text === 'retry' && requests.filter(r => r.messages.at(-1)?.content === text).length === 1) {
      return new Response(null, { status: 429 });
    }
    const frame = (content: string, finish_reason: string | null) => 'data: ' +
      JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + '\n\n';
    if (text === 'cut') {
      const attempt = requests.filter(r => r.messages.at(-1)?.content === text).length;
      if (attempt === 2) return new Response(null, { status: 429 });
      if (attempt === 1) return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(frame('visible fragment', null)));
          setTimeout(() => controller.close(), 600);
        },
      }));
    }
    if (text === 'cancel') return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frame('pending', null)));
        init.signal?.addEventListener('abort', () => { aborted = true; controller.close(); });
      },
    }));
    return new Response(frame('**OK**', null) + frame('\n\n```json\n{"value":42}\n```', 'stop') + 'data: [DONE]\n');
  });
  const studio = await createServer({ projectsDir: dir, configPath: join(dir, 'config.json'), webDistDir,
    enableWatcher: false, writeRuntimeState: false, templatesPath: join(dir, 'templates.json') });
  fixture.trackStudio(studio);
  t.mock.method(studio.providers, 'getAgentProviderApiKey', async () => 'fixture');
  t.mock.method(studio.providers, 'listModels', async () => []);
  t.mock.method(studio.providers, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, pipe: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setViewport({ width: 1280, height: 800 });
  await page.setRequestInterception(true);
  page.on('request', r => {
    const target = new URL(r.url());
    if (target.origin !== url) return r.abort();
    if (target.pathname === '/api/agents') return r.respond({ contentType: 'application/json', body: '{"agents":[]}' });
    return r.continue();
  });
  const capture = async (name: string) => {
    const folder = browserTestConfig.screenshots;
    if (!folder) return;
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: join(folder, name + '.png') as `${string}.png` });
  };
  const click = async (selector: string) => {
    await page.waitForSelector(selector, { visible: true });
    await page.click(selector);
  };
  const draft = '.lab-compose textarea';
  const send = async (value: string) => {
    await page.click(draft);
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type(value);
    await page.keyboard.press('Enter');
  };
  const finished = (count: number) => page.waitForFunction(n => document.querySelectorAll('.lab-copy').length === n, {}, count);
  await page.goto(url + '/?lang=zh-CN', { waitUntil: 'networkidle2' });
  await click('[data-testid=nav-model-lab]');
  await page.waitForSelector(draft);
  await capture('empty');
  await click('.lab-switch');
  await page.waitForSelector('.lab-models button');
  await capture('picker');
  await page.type('.lab input[type=search]', 'ACME');
  assert.equal((await page.$$('.lab-models button')).length, 1);
  await click('.lab-models button');
  await click('.lab header button:last-child');
  await page.select('.lab-settings select', '2');
  await page.type('.lab-settings input:not([type])', 'Fixture');
  await click('.lab-settings .lab-row button');
  await page.type('.lab input[name=temperature]', '0');
  await capture('settings');
  const system = await page.$eval('.lab-settings textarea', el => (el as HTMLTextAreaElement).value);
  assert.ok(system);
  await click('.lab-settings button[type=submit]');
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector(draft);
  await send('first');
  await finished(1);
  assert.deepEqual(Reflect.get(requests[0], 'reasoning'), { enabled: false });
  assert.equal(requests[0].temperature, 0);
  assert.deepEqual(requests[0].messages, [{ role: 'system', content: system }, { role: 'user', content: 'first' }]);
  await click('.lab-switch');
  await page.type('.lab input[type=search]', 'Beta');
  await click('.lab-models button');
  assert.equal(await page.$eval('.lab-effort select', el => (el as HTMLSelectElement).value), 'minimal');
  assert.equal(await page.$('.lab-effort option[value=none]'), null);
  await page.select('.lab-effort select', 'high');
  await send('cancel');
  await page.waitForFunction(() => document.querySelector('.lab-log')?.textContent?.includes('pending'));
  await click('.lab-primary');
  await page.waitForFunction(() => document.querySelector('.lab-compose textarea:read-write'));
  await send('retry');
  await click('.lab [role=alert] button');
  await finished(3);
  assert.ok(aborted);
  assert.equal(requests.length, 4);
  assert.equal(requests[3].model, 'other/beta');
  assert.deepEqual(Reflect.get(requests[3], 'reasoning'), { effort: 'high' });
  assert.deepEqual(requests[3].messages.map(m => m.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(requests[3].messages.at(-1)?.content, 'retry');
  assert.deepEqual(await page.$$eval('.lab-author', rows => rows.map(r => r.firstChild?.textContent)), ['acme/alpha:free', 'other/beta', 'other/beta']);
  await page.$eval('.lab-log', el => { el.scrollTop = 0; });
  await capture('chat');
  await click('.lab-toggle');
  await page.setViewport({ width: 420, height: 720 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await page.$eval('.lab-log', el => { el.scrollTop = el.scrollHeight; });
  await capture('narrow');
  await click('.text-diagnostics summary');
  await page.waitForSelector('.text-diagnostics pre');
  assert.equal(await page.$eval('.text-diagnostics pre:last-child', el => el.textContent), 'retry');
  assert.ok(await page.$eval('.text-diagnostics > div', el => el.scrollWidth <= el.clientWidth));
  await capture('narrow-request');
  await click('.lab header button:first-of-type');
  assert.equal(await page.$('.text-diagnostics'), null);
  await send('new');
  await finished(1);
  assert.equal(requests[4].messages.length, 2);
  assert.equal(requests[4].model, 'other/beta');
  assert.equal(requests[4].temperature, 0);
  await page.setViewport({ width: 1100, height: 740 });
  await click('.lab header button:last-child');
  await page.select('.lab-settings select', '3');
  await page.click('.lab-settings input:not([type])');
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.type('Renamed');
  await click('.lab-settings .lab-row button:nth-of-type(2)');
  assert.equal(await page.$eval('.lab-settings select option:last-child', el => el.textContent), 'Renamed');
  await click('.lab-settings .lab-row button:nth-of-type(3)');
  assert.equal((await page.$$('.lab-settings option')).length, 4);
  await click('.lab-settings .lab-row:last-child button:first-child');
  await click('.lab-settings button[type=submit]');
  await send('blank');
  await finished(2);
  assert.equal(requests[5].temperature, undefined);
  assert.equal(requests[5].messages[0].role, 'user');
  await page.goto(url + '/model-lab?lang=en-US', { waitUntil: 'networkidle2' });
  await page.waitForSelector(draft);
  await capture('english');
  await page.waitForSelector('.lab-session');
  assert.equal(await page.$eval('.lab-effort select', el => (el as HTMLSelectElement).value), 'high');
  await page.type('.lab-history input', 'retry');
  await page.waitForFunction(() => document.querySelectorAll('.lab-open').length === 1);
  await click('.lab-open');
  await finished(3);
  assert.deepEqual(await page.$$eval('.lab-user', els => els.map(el => el.textContent)), ['first', 'cancel', 'retry']);
  assert.match(await page.$eval('.lab-issue', el => el.textContent), /stopped/);
  assert.equal(await page.$('.text-diagnostics'), null);
  await capture('restored');
  await send('continue');
  await finished(4);
  assert.deepEqual(requests[6].messages.filter(m => m.role === 'user').map(m => m.content), ['first', 'retry', 'continue']);
  assert.equal(requests[6].model, 'other/beta');
  await click('.lab-session > button:last-child');
  await click('.lab-session .lab-row button:last-child');
  await page.waitForFunction(() => !document.querySelector('.lab-open') && !document.querySelector('.lab-user'));
  await click('.lab-toggle');
  await page.click(draft);
  await page.keyboard.type('first line');
  await page.$eval(draft, el => el.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', isComposing: true, bubbles: true, cancelable: true,
  })));
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await page.keyboard.sendCharacter('x'.repeat(3000));
  await page.keyboard.press('Enter');
  await finished(1);
  assert.equal(requests.length, 8);
  assert.equal(requests[7].messages[0].content, 'first line\n' + 'x'.repeat(3000));
  assert.ok(await page.$eval('.lab-log', el => el.scrollWidth <= el.clientWidth));
  await click('.lab header button:last-child');
  await page.type('.lab input[name=top_p]', '0');
  await click('.lab-settings button[type=submit]');
  await send('unsupported');
  await page.waitForSelector('.lab [role=alert]');
  assert.match(await page.$eval('.lab [role=alert]', el => el.textContent), /Unsupported/);
  assert.equal(requests.length, 8);
  await click('.lab header button:last-child');
  await click('.lab-settings .lab-row:last-child button:first-child');
  await click('.lab-settings button[type=submit]');
  await click('.lab header button:first-of-type');
  await send('cut');
  await page.waitForFunction(() => document.querySelector('.lab-log')?.textContent?.includes('visible fragment'));
  assert.ok(await page.$('.lab-compose textarea:read-only'));
  await capture('streaming');
  await finished(1);
  await click('.lab-issue summary');
  assert.match(await page.$eval('.lab-issue', el => el.textContent), /interrupted/);
  await capture('interrupted');
  const reopen = async (count: number) => {
    await page.goto(url + '/model-lab?lang=zh-CN', { waitUntil: 'networkidle2' });
    await page.type('.lab-history input', 'visible fragment');
    await page.waitForFunction(() => document.querySelectorAll('.lab-open').length === 1);
    await click('.lab-open');
    await finished(count);
    assert.match(await page.$eval('.lab-log article', el => el.textContent), /visible fragment/);
    assert.equal((await page.$$('.lab-issue')).length, 1);
  };
  await reopen(1);
  await click('.lab-issue summary');
  await capture('recovered');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
  }));
  await click('.lab-copy');
  assert.equal(await page.evaluate(() => document.body.dataset.copied), 'visible fragment');
  await page.type(draft, 'keep draft');
  await click('.lab-actions button:nth-child(2)');
  await page.waitForSelector('.lab footer [role=alert]');
  assert.equal(await page.$eval(draft, el => (el as HTMLTextAreaElement).value), 'keep draft');
  await finished(1);
  await click('.lab-actions button:first-child');
  await finished(2);
  assert.equal(requests.at(-1)?.messages.at(-2)?.content, 'visible fragment');
  await click('.lab-actions button:nth-child(2)');
  await finished(3);
  assert.deepEqual(requests.at(-1)?.messages, [{ role: 'user', content: 'cut' }]);
  await reopen(3);
  assert.equal(requests.length, 12);
  await capture('attempts');
  await send('permission');
  await click('.text-diagnostics summary');
  await page.waitForSelector('.text-diagnostics pre');
  const details = await page.$eval('.text-diagnostics', el => el.textContent);
  assert.match(details, /openrouter_key_limit/);
  assert.match(details, /响应正文JSON/);
  assert.doesNotMatch(details, /PRIVATE|fixture|visible fragment/);
  assert.equal(await page.$eval(draft, el => (el as HTMLTextAreaElement).value), 'permission');
  await capture('lab-403');
  assert.equal((await studio.store.listProjects()).length, 0);
});
