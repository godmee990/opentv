import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('v2 default and normal canvas video pickers show only H3 in both languages', async t => {
  const { executablePath } = browserTestConfig;
  if (!executablePath) return t.skip('Edge or Chrome required');
  const home = mkdtempSync(join(tmpdir(), 'normal-video-ui-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: join(home, 'v2'), PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0' });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'bytedance/seedance-2.0', modality: 'video' }] }));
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
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.setViewport({ width: 1440, height: 960 });
    const errors: string[] = [];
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
    assert.deepEqual(errors, []);
    await page.close();
  }
});
