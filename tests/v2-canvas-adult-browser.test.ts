import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { defaultAdultVideoConfig } from '../shared/v2/canvas-adult.ts';
import { runCommand } from '../server/child-processes.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { answerAppConfirmation } from './helpers/app-confirmation.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('signed-out canvas expands, audits, translates and plays a local take in both languages', async t => {
  const { executablePath } = browserTestConfig;
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg || !executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Edge or Chrome, web/dist and FFmpeg');
  const home = mkdtempSync(join(tmpdir(), 'canvas-browser-'));
  const dir = join(home, 'studio');
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: dir, PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0', FFMPEG_PATH: ffmpeg });
  const config = settingsStore(dir).update({ openrouter: { apiKey: 'fixture', sensitiveModel: 'fixture-director' } });
  const { loras, upsert, assets } = labStore(dir);
  const other = upsert({ fileName: 'cloud.safetensors', rating: 'excellent', defaultStrength: 0.8 });
  loras.save(other.id, { ...other, installStatus: 'installed' });
  const row = upsert({ fileName: 'sky.safetensors', rating: 'excellent' });
  loras.save(row.id, { ...row, installStatus: 'installed' });
  writeFileSync(join(dir, 'sample.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  assets.save('prop', { id: 'prop', slotRole: 'prop', label: 'Suitcase', fileName: 'sample.png', storagePath: 'sample.png',
    enabledByDefault: true, sortOrder: 0, mediaKind: 'image', mimeType: 'image/png', byteSize: 68, createdAt: '' });
  const clip = join(home, 'demo.mp4');
  await runCommand(ffmpeg, ['-f', 'lavfi', '-i', 'color=blue:s=64x64:d=1', '-pix_fmt', 'yuv420p', clip]);
  let requests = 0;
  let renders = 0;
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/chat/completions')) {
      if (fail) return Response.json({ error: { message: 'Mock upstream failure' } }, { status: 400 });
      await new Promise(resolve => setTimeout(resolve, 1400));
      const text = ++requests % 3 === 2 ? '向前走' : 'Walk';
      const content = ['subject_definitions','summary','retention_analysis','detailed_description','overall_soundscape','non_diegetic_music']
        .map(k => k + ':\n' + text + ' <Picture 1>').join('\n');
      return Response.json({ choices: [{ message: { content } }] });
    }
    if (path === '/api/ref2va') return Response.json({ origin: config.localH3.comfyUrl });
    if (path.endsWith('/result.mp4')) return new Response(new Uint8Array(readFileSync(clip)));
    if (init?.body instanceof FormData) {
      renders++;
      return Response.json({ id: path.split('/').at(-1), prompt_id: 'mock', url: path + '/result.mp4' });
    }
    return Response.json({ data: [] });
  });
  const server = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(server);
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, mode, add, expand, translate] of [
    ['en-US', 'Adult · Local H3', '+ Add asset', 'Generate 6-section prompt', 'Translate to English'],
    ['zh-CN', '成人 · 本地 H3', '+ 添加素材', '生成 6 段提示词', '一键翻译成英文'],
  ] as const) {
    await server.providers.updateUserSettings({ locale });
    const { project, canvas } = await server.store.createProject({ name: locale });
    const { node } = await server.store.addNode(project.id, canvas.id, { type: 'video', data: { prompt: 'Anime walk' } });
    const errors: string[] = [];
    const openPage = async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(10000);
      await page.setViewport({ width: 1360, height: 940 });
      page.on('pageerror', e => errors.push(String(e)));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      return page;
    };
    let page = await openPage();
    const selector = '.react-flow__node[data-id="' + node.id + '"]';
    const click = async (label: string) => {
      await page.waitForFunction(text => [...document.querySelectorAll('button,[role=tab]')].some(el => el.textContent?.trim() === text), {}, label);
      await page.evaluate(text => [...document.querySelectorAll<HTMLElement>('button,[role=tab]')].find(el => el.textContent?.trim() === text)?.click(), label);
    };
    try {
      await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id, { waitUntil: 'networkidle2' });
      await page.waitForSelector(selector);
      await page.$eval(selector, el => (el as HTMLElement).click());
      const regular = await page.$eval('.otv-param-dock', el => el.clientHeight);
      assert.ok(regular < 300);
      await click(mode);
      const style = '.otv-h3 select:has(option[value="anime_2d"])';
      await page.waitForSelector(style);
      assert.match(await page.$eval(style, s => (s as HTMLSelectElement).selectedOptions[0].text), /2D (Anime|动漫)/);
      await page.waitForSelector('select[aria-label="LoRA"] option[value="' + other.id + '"]');
      await page.select('select[aria-label="LoRA"]', other.id);
      const strength = '.otv-h3 input[type="number"][max="2"][min="0"][step="0.05"]';
      const value = () => page.$eval(strength, el => (el as HTMLInputElement).valueAsNumber);
      assert.equal(await value(), 0.35);
      await page.select(style, 'live_action');
      assert.equal(await value(), other.defaultStrength);
      await page.select(style, 'auto');
      assert.equal(await value(), 0.35);
      await page.select(style, 'live_action');
      await page.select(style, 'anime_2d');
      assert.equal(await value(), 0.35);
      await page.locator(strength).fill('0.55');
      assert.equal(await value(), 0.55);
      await page.waitForSelector('.otv-h3 [data-testid="dock-run-btn"]:disabled');
      assert.match(await page.$eval('.otv-h3 > .otv-h3-row small', el => el.textContent), /Ref2VA (Expand|扩写)/);
      assert.doesNotMatch(await page.$eval('.otv-h3', el => el.textContent), /\uFFFD/);
      await click(add);
      await click('Suitcase');
      await page.waitForSelector('.otv-h3-strip img');
      await page.select('.otv-h3-strip select', 'female');
      await page.waitForSelector('select[aria-label="LoRA"] option[value="' + row.id + '"]');
      assert.equal(await value(), 0.55);
      await page.select('select[aria-label="LoRA"]', row.id);
      assert.equal(await value(), 0.35);
      await page.select(style, 'live_action');
      assert.equal(await value(), row.defaultStrength);
      await page.select(style, 'anime_2d');
      await page.locator(strength).fill('0.55');
      for (const [width, height] of [[1280, 800], [1440, 900]]) {
        await page.setViewport({ width, height });
        const metrics = await page.$eval('[data-adult-video] .otv-param-dock', el => {
          const rect = el.getBoundingClientRect();
          const body = el.querySelector('fieldset')!;
          const editor = el.querySelector('textarea[rows="5"]')!;
          const button = el.querySelector('[data-testid="dock-run-btn"]')!;
          const bottom = button.getBoundingClientRect().bottom;
          body.scrollTop = body.scrollHeight;
          return { width: rect.width, height: rect.height, left: rect.left, top: rect.top, bottom: rect.bottom,
            overflow: [el, body, editor].some(item => item.scrollWidth > item.clientWidth),
            pinned: bottom === button.getBoundingClientRect().bottom && bottom <= rect.bottom,
            editor: editor.clientHeight };
        });
        t.diagnostic(JSON.stringify({ locale, width, metrics }));
        assert.ok(metrics.width >= 760 && metrics.height >= 450 && metrics.editor >= 158);
        assert.ok(metrics.left >= 0 && metrics.top >= 0 && metrics.bottom <= height && metrics.left + metrics.width <= width);
        assert.ok(metrics.pinned && !metrics.overflow);
      }
      await click(expand);
      assert.match(await answerAppConfirmation(page, 'confirm'), /OpenRouter/);
      await page.waitForSelector('.otv-h3 progress');
      await page.waitForFunction(() => [...document.querySelectorAll('.otv-h3 button')].some(el =>
        el.textContent?.includes('1s') && getComputedStyle(el, '::before').animationName === 'otv-prompt-spin'));
      await page.waitForSelector('.otv-h3 progress', { hidden: true });
      assert.match(await page.$eval('.otv-h3 .otv-prompt-progress', el => el.textContent), /成功|generated|complete/);
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.otv-h3 textarea[rows="5"]')?.value.includes('向前走'));
      await page.locator('.otv-h3 > .otv-h3-row button').click();
      await page.waitForSelector('.v2-detail[open] pre');
      await page.locator('.v2-detail header button').click();
      await click(translate);
      assert.match(await answerAppConfirmation(page, 'confirm'), /OpenRouter/);
      await page.waitForSelector('.otv-h3 progress');
      await page.waitForFunction(() => [...document.querySelectorAll('.otv-h3 button')].some(el =>
        el.textContent?.includes('1s') && getComputedStyle(el, '::before').animationName === 'otv-prompt-spin'));
      await page.waitForSelector('.otv-h3 progress', { hidden: true });
      assert.match(await page.$eval('.otv-h3 .otv-prompt-progress', el => el.textContent), /成功|generated|complete/);
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.otv-h3 textarea[rows="5"]')?.value.includes('Walk'));
      await page.locator('.otv-h3 [data-testid="dock-run-btn"]:enabled').click();
      await page.locator(selector + ' .otv-video-hud-btn').click();
      await page.waitForFunction(s => (document.querySelector<HTMLVideoElement>(s)?.readyState ?? 0) >= 2, {}, selector + ' video');
      const saved = (await server.store.getCanvas(project.id, canvas.id)).nodes.find(n => n.id === node.id)!;
      assert.equal(saved.data.adultVideo?.loraStrength, 0.55);
      assert.equal(saved.data.adultVideo?.visualStyle, 'anime_2d');
      assert.equal(saved.data.adultVideo?.references[0].role, 'female');
      assert.equal(saved.data.takeHistory?.[0].providerId, 'local-minimax-h3');
      fail = true;
      for (const label of [translate, expand]) {
        await click(label);
        await answerAppConfirmation(page, 'confirm');
        await page.waitForSelector('.otv-h3 .otv-prompt-progress[role=alert]');
        assert.ok(await page.$('.otv-h3 > .otv-h3-row button[title]'));
      }
      fail = false;
      await page.close();
      page = await openPage();
      const { node: next } = await server.store.addNode(project.id, canvas.id, { type: 'video', data: {
        contentRating: 'adult', adultVideo: { ...defaultAdultVideoConfig(), continuityMode: 'prev_last_frame' },
      } });
      await server.store.connectNodes(project.id, canvas.id, { source: node.id, target: next.id });
      await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id, { waitUntil: 'networkidle2' });
      const target = '.react-flow__node[data-id="' + next.id + '"]';
      await page.waitForSelector(target);
      await page.$eval(target, el => (el as HTMLElement).click());
      const frame = '.otv-h3-strip img[src*="/api/v2/canvas-adult/last-frame?"]';
      await page.waitForFunction(s => document.querySelector<HTMLImageElement>(s)?.naturalWidth === 64, {}, frame);
      const params = new URL(await page.$eval(frame, el => (el as HTMLImageElement).src)).searchParams;
      assert.equal(params.get('projectId'), project.id);
      assert.equal(params.get('relativePath'), saved.data.takeHistory![0].outputAssets![0].relativePath);
      assert.equal(params.get('offset'), '0.15');
      assert.equal(await page.$('.otv-h3-strip video'), null);
      const strip = await page.$eval('.otv-h3-strip', el => el.textContent);
      assert.match(strip, /Previous last frame|上一镜尾帧/);
      assert.doesNotMatch(strip, /\uFFFD/);
      await page.locator('.otv-h3 input[max="15"][step="0.05"]').fill('0.5');
      await page.waitForFunction(s => {
        const image = document.querySelector<HTMLImageElement>(s);
        return image?.naturalWidth === 64 && new URL(image.src).searchParams.get('offset') === '0.5';
      }, {}, frame);
      assert.deepEqual(errors, []);
    } catch (error) {
      t.diagnostic(JSON.stringify({ errors, requests, renders, text: await page.evaluate(() => document.body.innerText.slice(-700)) }));
      throw error;
    } finally {
      await page.close();
    }
  }
  assert.equal(requests, 6);
  assert.equal(renders, 2);
});
