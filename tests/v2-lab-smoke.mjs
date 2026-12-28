import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as mockServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { labEn, labZh } from '../web/src/i18n/lab.ts';

const prompt = ['Scene', 'Subject', 'Motion', 'Camera', 'Lighting', 'Sound'].join('\n');

export async function smoke(env) {
  const home = await mkdtemp(join(tmpdir(), 'opentv-lab-'));
  Object.assign(env, {
    HOME: home, USERPROFILE: home, OPENTV_HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'),
    OPENTV_PROJECTS_DIR: join(home, 'projects'), OPENTV_CONFIG_PATH: join(home, 'config.json'),
    OPENTV_V2_DATA_DIR: join(home, 'v2-state'), OPENTV_TELEMETRY: '0',
  });
  const { createServer } = await import('../server/index.ts');
  const calls = [];
  const renders = [];
  const errors = [];
  let deny = false;
  let origin;
  const mock = mockServer(async (req, res) => {
    const send = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const path = req.url;
    if (path === '/api/ref2va') return send({ origin });
    if (path === '/models/loras') return send(['example.safetensors']);
    if (path.endsWith('/result.mp4')) {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      return res.end(await readFile('web/public/campaigns/yearend-hero-6s.mp4'));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (path === '/chat/completions') {
      calls.push(JSON.parse(Buffer.concat(chunks)));
      await new Promise(done => setTimeout(done, 750));
      return deny ? send({ error: { message: 'denied' } }, 403) : send({ choices: [{ message: { content: prompt } }] });
    }
    const id = path.split('/').at(-1);
    if (req.method === 'POST') {
      const body = await new Response(Buffer.concat(chunks), { headers: req.headers }).formData();
      renders.push(body);
      return send({ id, prompt_id: id }, 202);
    }
    return send({ id, prompt_id: id, url: path + '/result.mp4' });
  });
  let browser, studio;
  try {
    await new Promise(done => mock.listen(0, '127.0.0.1', done));
    origin = 'http://127.0.0.1:' + mock.address().port;
    studio = await createServer({
      webDistDir: resolve('web/dist'), projectsDir: env.OPENTV_PROJECTS_DIR, configPath: env.OPENTV_CONFIG_PATH,
      templatesPath: join(home, 'templates.json'), enableWatcher: false, tracking: { spmA: null },
    });
    const { url } = await studio.listen(0, '127.0.0.1');
    console.log('Isolated server', url);
    async function api(path, body, method = 'PUT') {
      const res = await fetch(url + '/api/v2/' + path, body && {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.ok(res.ok, path + ' ' + res.status);
      return res.json();
    }
    const initial = await api('settings');
    const localH3 = { bridgeUrl: origin, comfyUrl: origin };
    await api('settings', { openrouter: { baseUrl: origin, apiKey: 'fixture-private' }, localH3 });
    await api('prompts/v2.ref2va.standard', { customText: 'smoke system' });
    await api('prompts/v2.ref2va.sensitive_framing', { customText: 'smoke framing' });
    const examples = [{ id: 'one', mediaKind: 'image', url: 'https://example.invalid/image', prompt: '  First example  ' }];
    await api('loras', { fileName: 'sample', triggerWords: 'sun', recommendedParams: { samplePrompt: '  Beach  ' }, examples }, 'POST');
    await api('loras', { fileName: 'fallback', recommendedParams: { samplePrompt: ' ' }, examples }, 'POST');
    await api('loras', { fileName: 'empty' }, 'POST');
    browser = await puppeteer.launch({ executablePath: env.CHROME_PATH, userDataDir: join(home, 'browser'),
      headless: true, pipe: true, args: ['--disable-gpu', '--no-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    let transfer = 0;
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (request.url().endsWith('/install-status') && transfer > 0) {
        const percent = Math.min(100, transfer++ * 25);
        return request.respond({ contentType: 'application/json', body: JSON.stringify({
          fileName: 'example.safetensors', status: percent === 100 ? 'installed' : 'downloading',
          percent, bytesDownloaded: percent, totalBytes: 100,
        }) });
      }
      return request.continue();
    });
    const tab = '.v2-studio > .v2-actions button:nth-child(4)';
    const click = async selector => {
      await page.waitForSelector(selector, { visible: true });
      await page.click(selector);
    };
    const fill = async (name, value, scope = '') => {
      await page.focus(scope + '[name=' + name + ']');
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.sendCharacter(value);
    };
    for (const [locale, copy, width] of [['en-US', labEn, 1440], ['zh-CN', labZh, 900]]) {
      await studio.providers.updateUserSettings({ locale });
      const live = process.argv.includes('--live-h3');
      if (live) await api('settings', { localH3: initial.localH3 });
      await page.setViewport({ width, height: 850 });
      await page.goto(url + '/settings/v2');
      await click(tab);
      assert.equal(await page.$eval(tab, el => el.textContent.trim()), copy.title);
      await click('[data-lab=sync]');
      await page.waitForSelector('.lab-library [role=status]');
      console.log(locale, live ? 'Live' : 'Mock', await page.$eval('.lab-library [role=status]', el => el.textContent));
      const saved = await api('settings', { localH3 });
      assert.equal(saved.localH3.bridgeUrl, origin);
      for (const role of ['male', 'female']) {
        const path = join(home, role + '.png');
        await writeFile(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
        const selector = '[data-role=' + role + ']';
        await (await page.$(selector + ' input[type=file]')).uploadFile(path);
        await page.waitForSelector(selector + ' img, .lab-main [role=alert]');
        assert.equal(await page.$eval('.lab-main', el => el.querySelector('[role=alert]')?.textContent), undefined);
      }
      await page.reload();
      await click(tab);
      transfer = 1;
      const original = '.lab-list button[title="example.safetensors"]';
      await click(original);
      await page.waitForSelector('.lab-badge[data-status=downloading]');
      assert.equal(await page.$eval(original + ' [data-status]', el => el.textContent), copy.badges.downloading);
      await page.waitForSelector('.lab-progress progress[value]');
      await page.waitForFunction(() => document.querySelector('.lab-main code')?.textContent.includes('<Picture 2> female.png'));
      assert.match(await page.$eval('.lab-main code', el => el.textContent), /<Picture 1> male.png/);
      await page.waitForSelector('.lab-badge[data-status=installed]');
      const filter = '.lab-library [name=installStatus]';
      await page.select(filter, 'installed');
      assert.equal(await page.$eval(original + ' [data-status]', el => el.textContent), copy.badges.installed);
      assert.equal(await page.$('.lab-list [data-status]:not([data-status=installed])'), null);
      await page.select(filter, 'not_installed');
      assert.equal(await page.$(original), null);
      await page.select(filter, '');
      const words = 'sun-' + locale;
      const toggle = '[name=includeTriggerWords]';
      const draft = () => page.$eval('[name=draft]', el => el.value);
      await fill('draft', 'Keep my draft');
      await fill('triggerWords', words, '.lab-triggers ');
      await click('.lab-triggers button');
      await page.waitForFunction(word => document.querySelector('.lab-card .v2-actions button')?.textContent === word, {}, words);
      assert.equal(await draft(), 'Keep my draft');
      await page.reload();
      await click(tab);
      await click(original);
      await page.waitForSelector(toggle);
      assert.equal(await page.$eval('.lab-triggers input', el => el.value), words);
      assert.deepEqual(await page.$eval(toggle, el => [
        el.checked, el.parentElement.textContent, ...Array.from(el.closest('.v2-fields').querySelectorAll('select,input'), field => field.type),
      ]), [false, copy.includeTriggerWords, 'select-one', 'select-one', 'checkbox']);
      await click(toggle);
      await page.evaluate(text => Array.from(document.querySelectorAll('.lab-card button')).find(b => b.textContent === text).click(), copy.insert);
      assert.equal(await page.$eval('[name=draft]', el => el.value), words);
      await fill('draft', 'Dawn over the valley. '.repeat(350));
      deny = false;
      await click('[data-lab=expand]');
      await page.waitForSelector('.lab-spinner');
      await page.waitForFunction(value => document.querySelector('[data-lab=waiting]')?.textContent.includes(value), {}, copy.requesting);
      await page.waitForFunction(value => document.querySelector('[name=finalPrompt]').value === value, {}, prompt);
      const trace = await page.$eval('[data-lab=trace]', el => el.textContent.split(' · ').at(-1));
      await verifyTrace(page, '[data-lab=trace]');
      const included = await api('llm-logs/' + trace);
      assert.ok(included.messages[1].text.includes(words));
      assert.equal(included.messages[1].text, calls.at(-1).messages[1].content[0].text);
      await click(original);
      assert.equal(await draft(), 'Dawn over the valley. '.repeat(350));
      await click('.lab-list button[title=sample]');
      assert.equal(await draft(), 'Beach');
      assert.equal(await page.$eval(toggle, el => el.checked), false);
      assert.equal(await page.$eval('[name=finalPrompt]', el => el.value), '');
      assert.equal(await page.$('[data-lab=trace], [data-lab=waiting]'), null);
      await page.evaluate(text => Array.from(document.querySelectorAll('.lab-card button')).find(b => b.textContent === text).click(), copy.applyExample);
      assert.equal((await draft()).trim(), 'First example');
      await click('.lab-list button[title=fallback]');
      assert.equal(await draft(), 'First example');
      await click('.lab-list button[title=empty]');
      assert.equal(await draft(), '');
      await click(original);
      await fill('draft', 'Dawn over the valley. '.repeat(350));
      await page.select('[name=contentMode]', 'sensitive');
      await page.waitForFunction(value => document.querySelector('.lab-main').textContent.includes(value), {}, copy.fallback);
      deny = true;
      await click('[data-lab=expand]');
      await page.waitForSelector('.lab-main [role=alert]');
      assert.match(await page.$eval('.lab-main [role=alert]', el => el.textContent), /403.*denied/);
      assert.equal(await page.$eval('[data-lab=expand]', el => el.textContent.trim()), copy.retry);
      await click('[data-lab=trace]');
      await page.waitForSelector('.v2-detail[open] pre');
      const messages = await page.$eval('.v2-detail section:nth-of-type(2) pre', el => JSON.parse(el.textContent));
      assert.equal(messages[0].text, 'smoke system\n\nsmoke framing');
      assert.equal(messages[1].text, calls.at(-1).messages[1].content[0].text);
      assert.equal(messages[1].attachments.length, 2);
      assert.ok(!messages[1].text.includes(words));
      assert.doesNotMatch(JSON.stringify(messages), /base64/);
      await click('.v2-detail button');
      await page.waitForSelector('.v2-detail', { hidden: true });
      await click('[data-lab=manual]');
      assert.equal(await page.$eval('[name=finalPrompt]', el => el === document.activeElement), true);
      deny = false;
      await click('[data-lab=expand]');
      await page.waitForFunction(() => !document.querySelector('.lab-spinner, .lab-main [role=alert]'));
      const before = calls.length;
      const previousVideos = await page.$$eval('.lab-main video', nodes => nodes.length);
      await fill('finalPrompt', prompt + ' edited');
      await click('[data-lab=render]');
      await page.waitForFunction(() => document.querySelectorAll('[data-lab=progress] progress').length === 2);
      await page.reload();
      await click(tab);
      await page.waitForSelector('[data-lab=progress] progress');
      await page.waitForFunction(n => document.querySelectorAll('.lab-main video').length === n + 1 &&
        document.querySelector('.lab-main details[open] video')?.readyState >= 1, {}, previousVideos);
      await verifyTrace(page, '[data-lab=run-trace]');
      const form = '.lab-main details[open] form';
      await page.select(form + ' select', 'excellent');
      await page.type(form + ' textarea', 'keep');
      await click(form + ' button');
      await page.waitForFunction(value => document.querySelector('.lab-main details[open] summary').textContent.includes(value), {}, copy.excellent);
      assert.equal((await api('lora-test/runs'))[0].notes, 'keep');
      await click('[data-lab=reuse]');
      await fill('loraStrength', '0.7');
      await click('[data-lab=render]');
      await page.waitForFunction(n => document.querySelectorAll('.lab-main video').length === n + 2, {}, previousVideos);
      const [a, b] = renders.slice(-2);
      assert.equal(a.get('prompt_provider'), 'none');
      assert.match(a.get('prompt'), /edited$/);
      assert.equal(a.get('prompt'), b.get('prompt'));
      assert.equal(a.get('settings'), b.get('settings'));
      assert.equal(JSON.parse(b.get('loras'))[0].strength, 0.7);
      assert.equal(calls.length, before);
      assert.equal((await api('lora-test/runs'))[0].reusedPromptFromRunId, (await api('lora-test/runs'))[1].runId);
      const [deleted, kept] = await api('lora-test/runs');
      page.once('dialog', dialog => dialog.accept());
      await click('[data-lab=delete-run]');
      await page.waitForFunction(n => document.querySelectorAll('.lab-main video').length === n + 1, {}, previousVideos);
      const remaining = await api('lora-test/runs');
      assert.equal(remaining[0].runId, kept.runId);
      assert.ok(!remaining.some(row => row.runId === deleted.runId));
      assert.deepEqual(errors, []);
      console.log(locale, 'trigger edits, toggle, audit, fallback, 403, preview, review, rerun and delete passed', calls.length, renders.length);
      for (const item of await api('assets')) await fetch(url + '/api/v2/assets/' + item.id, { method: 'DELETE' });
    }
  } finally {
    await browser?.close();
    await studio?.close();
    mock.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function verifyTrace(page, selector) {
  await page.waitForSelector(selector, { visible: true });
  await page.$eval(selector, el => el.scrollIntoView({ block: 'center' }));
  const state = () => page.$eval(selector, el => ({
    url: location.href, top: el.getBoundingClientRect().top, trace: el.textContent.split(' · ').at(-1),
    draft: document.querySelector('[name=draft]').value, selection: document.querySelector('h2:has(+ .lab-badge)').textContent,
  }));
  const before = await state();
  await page.click(selector);
  await page.waitForSelector('.v2-detail[open] pre');
  assert.deepEqual(await state(), before);
  assert.ok(await page.$eval('.v2-detail', (el, id) => el.textContent.includes(id), before.trace));
  const bounds = await page.$eval('.v2-detail', dialog => {
    const button = dialog.querySelector('button');
    const body = dialog.querySelector('.v2-detail-body');
    const initial = button.getBoundingClientRect().top;
    body.scrollTop = body.scrollHeight;
    const { top, bottom } = button.getBoundingClientRect();
    return { initial, top, bottom, headerHeight: dialog.querySelector('header').offsetHeight, scroll: body.scrollTop };
  });
  console.log(selector, bounds);
  assert.ok(bounds.scroll > 1000);
  assert.equal(bounds.top, bounds.initial);
  assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.headerHeight);
  await page.click('.v2-detail button');
  await page.waitForSelector('.v2-detail', { hidden: true });
  assert.deepEqual(await state(), before);
}
