import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { runCommand } from '../server/child-processes.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { installRoutes } from '../server/v2/install-routes.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('batch confirmation, contact strips, keyboard grading and purge in both languages', async t => {
  const { executablePath } = browserTestConfig;
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg || !executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Edge or Chrome, web/dist and FFmpeg');
  const home = mkdtempSync(join(tmpdir(), 'batch-browser-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: join(home, 'empty'), PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0', FFMPEG_PATH: ffmpeg });
  const server = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(server);
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  const video = join(home, 'demo.mp4');
  await runCommand(ffmpeg, ['-f', 'lavfi', '-i', 'color=blue:s=64x64:d=5', '-pix_fmt', 'yuv420p', video]);
  for (const [locale, expected] of [['en-US', 'Included 3 / 23'], ['zh-CN', '已纳入 3 / 23']] as const) {
    const dir = join(home, locale);
    await server.providers.updateUserSettings({ locale });
    const config = settingsStore(dir).update({ openrouter: { apiKey: 'mock', sensitiveModel: 'fixture-director' },
      localH3: { sshUser: 'fixture', sshKeyPath: join(dir, 'mock') } });
    const { loras, upsert, assets } = labStore(dir);
    for (const name of Array.from({ length: 23 }, (_, i) => String(i))) {
      const row = upsert({ fileName: name + '.safetensors' });
      loras.save(row.id, { ...row, installStatus: 'installed' });
    }
    writeFileSync(join(dir, 'sample.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
    for (const slotRole of ['male', 'female'] as const) {
      assets.save(slotRole, { id: slotRole, slotRole, label: slotRole, fileName: 'sample.png', storagePath: 'sample.png',
        enabledByDefault: true, sortOrder: 0, mediaKind: 'image', mimeType: 'image/png', byteSize: 68, createdAt: '' });
    }
    let calls = 0;
    const gate = Promise.withResolvers<void>();
    const renderGate = Promise.withResolvers<void>();
    let deletes = 0;
    const mock: typeof fetch = async url => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/chat/completions')) {
        calls++;
        await gate.promise;
        return Response.json({ choices: [{ message: { content: '{"draftZh":"Demo","draftEn":"Demo"}' } }] });
      }
      if (path === '/api/ref2va') {
        await renderGate.promise;
        return Response.json({ origin: config.localH3.comfyUrl });
      }
      if (path.endsWith('/result.mp4')) return new Response(new Uint8Array(readFileSync(video)));
      return Response.json({ id: path.split('/').at(-1), prompt_id: 'mock', url: path + '/result.mp4' });
    };
    const api = v2Routes(dir, mock);
    const cleanup = installRoutes(dir, dir, mock, undefined, async () => { deletes++; });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    await page.setViewport({ width: locale === 'zh-CN' ? 980 : 1440, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.setRequestInterception(true);
    page.on('request', async req => {
      const path = new URL(req.url()).pathname;
      if (path.endsWith('/auth/status') || !path.startsWith('/api/v2/')) return req.continue();
      if (path.endsWith('/file')) return req.respond({ contentType: 'image/png', body: readFileSync(join(dir, 'sample.png')) });
      const route = path.slice('/api/v2'.length);
      const endpoint = route.endsWith('/purge-rejected') ? cleanup : api;
      const response = await endpoint.request(route, { method: req.method(), body: req.postData() });
      return req.respond({ status: response.status, contentType: response.headers.get('Content-Type') ?? 'application/json',
        body: Buffer.from(await response.arrayBuffer()) });
    });
    const click = async (selector: string) => {
      await page.waitForSelector(selector, { visible: true });
      await page.click(selector);
    };
    await page.goto(url + '/settings/v2');
    await page.waitForSelector('input[aria-label="Civitai API Key"]');
    await click('.v2-studio > .v2-actions button:nth-child(4)');
    await click('[data-eval-tab]');
    await page.waitForNetworkIdle();
    await click('[data-preset=installed]');
    await click('[data-eval-create]:enabled');
    const clear = '.eval-studio summary [data-include-all=false]';
    const all = '.eval-studio summary [data-include-all=true]';
    const boxes = '.eval-studio details[open] input[type=checkbox]';
    await click(clear + ':enabled');
    await page.waitForSelector(all + ':enabled');
    assert.equal((await page.$$('.eval-progress[data-state=pending] progress[value="0"]')).length, 23);
    assert.ok(await page.$('summary progress[value="0"]'));
    assert.equal((await page.$$(boxes)).length, 23);
    assert.equal((await page.$$(boxes + ':checked')).length, 0);
    await click(all + ':enabled');
    await page.waitForSelector(clear + ':enabled');
    assert.equal((await page.$$(boxes + ':checked')).length, 23);
    await click(clear + ':enabled');
    await page.waitForSelector(all + ':enabled');
    for (let n = 1; n <= 3; n++) {
      await click(boxes + ':enabled:not(:checked)');
      await page.waitForFunction((s, count) => document.querySelectorAll(s).length === count, {}, boxes + ':checked', n);
    }
    const controls = await page.$eval('.eval-controls', el => el.textContent);
    assert.ok(controls.includes(expected));
    assert.match(await page.$eval('.eval-studio option:checked', el => el.textContent), /3 \/ 23/);
    const modal = 'dialog.v2-batch[open]';
    await click('[data-batch=eval]:enabled');
    assert.match(await page.$eval(modal, el => el.textContent), /3 .{0,2}LoRA/);
    await click(modal + ' [data-confirm]');
    await page.waitForSelector('.eval-studio > .v2-actions [data-eval-cancel]');
    const generating = '.lab-panel > .eval-progress[data-state=preparing]';
    assert.equal((await page.$$(generating + ' progress[value="25"]')).length, 2);
    const initial = await page.$eval(generating, el => el.textContent);
    assert.ok(initial.includes(config.openrouter.sensitiveModel));
    await page.waitForFunction((s, text) => document.querySelector(s)?.textContent !== text, {}, generating, initial);
    assert.ok(await page.$('summary progress[value="33"]'));
    await click('summary [data-eval-cancel]');
    await page.waitForSelector('.eval-studio details[open] .eval-controls:not(:has([data-eval-cancel]))');
    gate.resolve();
    await page.waitForSelector(clear + ':enabled');
    assert.equal(calls, 2);
    await click('.eval-studio > .v2-actions button:first-child');
    await click('[data-preset=installed]');
    await click('[data-eval-create]:enabled');
    await click(clear + ':enabled');
    await page.waitForSelector(all + ':enabled');
    await click(boxes + ':enabled:not(:checked)');
    await page.waitForSelector(clear + ':enabled');
    await click(boxes + ':enabled:not(:checked)');
    await click('[data-batch=eval]:enabled');
    const warning = await page.$eval(modal, el => el.textContent);
    assert.ok(warning.includes('2') && warning.includes(config.openrouter.sensitiveModel));
    await click(modal + ' button:first-child');
    assert.equal(calls, 2);
    await click('[data-batch=eval]');
    await click(modal + ' [data-confirm]');
    await page.waitForSelector('[data-eval-start]:enabled');
    assert.equal((await page.$$('.eval-progress[data-state=prepared] progress[value="50"]')).length, 2);
    await click('[data-eval-start]:enabled');
    await page.waitForSelector('.eval-progress[data-state=rendering] progress[value="65"]');
    renderGate.resolve();
    await page.waitForFunction(() => document.querySelectorAll('.eval-strip img').length === 8);
    assert.equal((await page.$$('.eval-progress[data-state=succeeded] progress[value="100"]')).length, 2);
    assert.ok(await page.$('summary progress[value="100"]'));
    assert.equal(calls, 4);
    await click('.eval-strip button');
    await click('.eval-lightbox[open] button');
    await page.keyboard.press('1');
    await page.waitForSelector('[data-grade=excellent][aria-pressed=true]');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('4');
    await page.waitForSelector('[data-grade=rejected][aria-pressed=true]');
    await click('[data-cleanup=purge]:enabled');
    assert.equal(await page.$$eval('.cleanup[open] li', rows => rows.length), 1);
    await click('.cleanup[open] [data-delete-confirm]');
    await page.waitForSelector('[data-cleanup=purge]:disabled');
    await page.waitForNetworkIdle();
    assert.equal(deletes, 1);
    assert.deepEqual(loras.list().map(i => i.rating).filter(Boolean), ['excellent']);
    assert.doesNotMatch(await page.$eval('.v2-studio', el => el.textContent), /\?{2}|\uFFFD|\s\?\s/);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
