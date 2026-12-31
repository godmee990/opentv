import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('v2 bilingual pickers default to local H3, permit cloud images and render without login', async t => {
  const { executablePath } = browserTestConfig;
  const { ffmpeg } = await resolveMediaBinaries();
  if (!executablePath || !ffmpeg) return t.skip('Edge or Chrome and FFmpeg required');
  const home = mkdtempSync(join(tmpdir(), 'normal-video-ui-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: join(home, 'v2'), PATH: browserTestConfig.path, FFMPEG_PATH: ffmpeg, OPENTV_TELEMETRY: '0' });
  const bridge = settingsStore(join(home, 'v2')).read().localH3;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(String(url));
    if (path.hostname === 'openrouter.ai') return Response.json({ data: [
      { id: 'bytedance/seedance-2.0', modality: 'video' }, { id: 'google/gemini-2.5-flash-image', modality: 'image' },
    ] });
    assert.equal(path.origin, bridge.bridgeUrl);
    if (path.pathname === '/api/image') return Response.json({ origin: bridge.comfyUrl,
      capabilities: { image: true, edit: true }, model: 'mock', vae: 'mock' });
    if (path.pathname.endsWith('/result.png')) return new Response(png, { headers: { 'content-type': 'image/png' } });
    return Response.json({ id: path.pathname.split('/').at(-1), prompt_id: 'mock', url: path.pathname + '/result.png' });
  });
  const studio = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(studio);
  await studio.providers.upsertProvider({ id: 'openrouter', enabled: true, apiKey: 'mock' });
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const locale of ['en-US', 'zh-CN'] as const) {
    await studio.providers.updateUserSettings({ locale });
    const { project, canvas } = await studio.store.createProject({ name: locale });
    const { node } = await studio.store.addNode(project.id, canvas.id, { type: 'video', data: {
      prompt: 'Walk', model: 'bytedance/seedance-2.0', providerId: 'openrouter', mode: 'image-to-video' } });
    const image = await studio.store.addNode(project.id, canvas.id, { type: 'image', position: { x: 600, y: 100 },
      data: { prompt: 'Tree', mode: 'text-to-image' } });
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.setViewport({ width: 1440, height: 960 });
    const errors: string[] = [];
    page.on('response', response => { if (response.status() >= 400) errors.push(new URL(response.url()).pathname); });
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const verify = async (selector: string) => {
      await page.waitForSelector(selector);
      const text = await page.$$eval(selector, els => els.map(e => e.textContent).join(' '));
      assert.match(text, /Local MiniMax H3/);
      assert.match(text, /Ref2VA/);
      assert.match(text, /FL2VA/);
      assert.doesNotMatch(text, /OpenRouter|Seedance|flux-video|\uFFFD|\?\?/i);
    };
    await page.goto(url + '/settings/defaults', { waitUntil: 'networkidle2' });
    const defaults = '[data-testid="default-model-video"]';
    await page.waitForSelector(defaults);
    assert.match(await page.$eval(defaults, el => el.textContent), /Local MiniMax H3/);
    await page.click(defaults);
    await verify('[data-testid^="default-model-video-option-"]');
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id, { waitUntil: 'networkidle2' });
    await page.locator('.react-flow__node[data-id="' + node.id + '"]').click();
    await page.locator('[data-testid="dock-models-btn"]').click();
    await verify('.otv-dock-popover-models .otv-mention-item');
    await page.keyboard.press('Escape');
    await page.locator('.react-flow__node[data-id="' + image.node.id + '"]').click();
    const label = { 'zh-CN': 'MiniMax H3 生图（本地）', 'en-US': 'MiniMax H3 Image (Local)' }[locale];
    const picker = '[data-testid="dock-models-btn"]';
    await page.locator(picker).click();
    const rows = '.otv-dock-popover-models .otv-model-row';
    await page.waitForSelector(rows);
    const names = await page.$$eval(rows, els => els.map(el => el.textContent ?? ''));
    assert.ok(names[0].includes(label), JSON.stringify(names));
    assert.doesNotMatch(names.join(' '), /\uFFFD|\?\?/);
    const cloud = names.findIndex(name => /gemini|banana/i.test(name));
    assert.ok(cloud > 0, JSON.stringify(names));
    assert.equal(await page.$eval(rows, el => el.classList.contains('active')), true);
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="dock-run-btn"]:enabled').click();
    const readImage = async () => (await studio.store.getCanvas(project.id, canvas.id)).nodes.find(n => n.id === image.node.id)!.data;
    for (let i = 0; i < 60 && !(await readImage()).outputAssets?.length; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await readImage()).status, 'completed', await page.$eval('body', el => el.innerText.slice(-700)));
    await page.locator(picker).click();
    await page.waitForSelector(rows);
    await (await page.$$(rows))[cloud].click();
    await page.waitForFunction(selector => /gemini|banana/i.test(document.querySelector(selector)?.textContent ?? ''), {}, picker);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
