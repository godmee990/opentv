import { verifyDirector } from './v2-director-smoke.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as mockServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

export async function smoke(env) {
  const home = await mkdtemp(join(tmpdir(), 'opentv-v2-'));
  const liveKey = process.argv.includes('--live-openrouter') && env.OPENROUTER_API_KEY;
  Object.assign(env, {
    HOME: home, USERPROFILE: home, OPENTV_HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'),
    OPENTV_PROJECTS_DIR: join(home, 'projects'), OPENTV_CONFIG_PATH: join(home, 'config.json'),
    OPENTV_V2_DATA_DIR: join(home, 'v2-state'), OPENTV_TELEMETRY: '0',
  });
  const { createServer } = await import('../server/index.ts');
  const mock = mockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }));
  });
  let browser;
  let studio;
  try {
    await new Promise(done => mock.listen(0, '127.0.0.1', done));
    studio = await createServer({
      webDistDir: resolve('web/dist'), projectsDir: env.OPENTV_PROJECTS_DIR, configPath: env.OPENTV_CONFIG_PATH,
      templatesPath: join(home, 'templates.json'), enableWatcher: false, tracking: { spmA: null },
    });
    await studio.providers.updateUserSettings({ locale: 'en-US' });
    const { url } = await studio.listen(0, '127.0.0.1');
    console.log('Studio', url);
    async function request(path, method = 'GET', body) {
      const res = await fetch(url + '/api/v2/' + path, {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(path + ' HTTP ' + res.status);
      return res.json();
    }
    const initial = await request('settings');
    assert.equal(initial.openrouter.sensitiveModel, '');
    const openrouter = liveKey ? { apiKey: liveKey } : {
      baseUrl: 'http://127.0.0.1:' + mock.address().port, apiKey: 'synthetic-credential',
    };
    const saved = await request('settings', 'PUT', { openrouter });
    assert.ok(saved.openrouter.hasApiKey && !('apiKey' in saved.openrouter));
    if (process.argv.includes('--live-h3')) console.log('H3', (await request('h3/health', 'POST', {})).checks);
    const result = await request('openrouter/test', 'POST', {});
    console.log(liveKey ? 'OpenRouter' : 'Mock', result);
    const list = await request('llm-logs');
    assert.equal(list.items[0].traceId, result.traceId);
    assert.equal((await request('llm-logs/' + result.traceId)).traceId, result.traceId);
    if (!liveKey) assert.equal(result.status, 'ok');
    browser = await puppeteer.launch({
      executablePath: env.CHROME_PATH, userDataDir: join(home, 'browser'), headless: true, pipe: true, args: ['--disable-gpu', '--no-sandbox'], timeout: 12000,
    });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('console', msg => { if (msg.type() === 'error') errors.push('console error'); });
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(url + '/settings/v2');
    await page.waitForSelector('.v2-studio input[type=password]', { timeout: 10000 });
    await page.click('.v2-actions button:nth-child(2)');
    await page.waitForSelector('.v2-table tbody tr');
    await page.click('.v2-table tbody tr');
    await page.waitForFunction(id => document.querySelector('dialog[open]')?.textContent.includes(id), {}, result.traceId);
    await page.mouse.click(10, 100);
    await page.waitForSelector('.v2-detail', { hidden: true });
    await page.click('.v2-actions button:first-child');
    async function verifySettings() {
      const settingsUrl = page.url();
      await page.click('.v2-studio fieldset .v2-actions button:last-child');
      await page.waitForSelector('[data-action=trace]');
      await page.click('[data-action=trace]');
      await page.waitForSelector('.v2-detail[open] pre');
      assert.equal(page.url(), settingsUrl);
      assert.ok(await page.$('.v2-studio input[type=password]'));
      const latest = (await request('llm-logs')).items[0];
      assert.notEqual(latest.traceId, result.traceId);
      assert.ok(await page.$eval('.v2-detail', (el, id) => el.textContent.includes(id), latest.traceId));
      await page.click('.v2-detail button');
      await page.waitForSelector('.v2-detail', { hidden: true });
    }
    if (!liveKey) {
      await verifySettings();
      await verifyDirector(page, 'AI Director Center');
    }
    await studio.providers.updateUserSettings({ locale: 'zh-CN' });
    const { zh } = await import('../web/src/i18n/zh.ts');
    await page.setViewport({ width: 900, height: 720 });
    await page.reload();
    await page.waitForSelector('.v2-studio input[type=password]');
    await page.waitForFunction(label => document.querySelector('.v2-actions')?.textContent.includes(label), {}, zh.v2.config);
    await page.click('.v2-actions button:nth-child(2)');
    await page.waitForSelector('.v2-table tbody tr');
    await page.click('.v2-actions button:first-child');
    if (!liveKey) await verifySettings();
    if (!liveKey) await verifyDirector(page, zh.v2.director);
    assert.deepEqual(errors, []);
    console.log('Browser settings, audit list and trace detail passed');
  } finally {
    await browser?.close();
    await studio?.close();
    mock.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
