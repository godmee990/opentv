import assert from 'node:assert/strict';
import { getEnvironmentData } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { browserTestConfig, resolveChromeBinary } from './helpers/browser.ts';
import { VALID_MP4_BUFFER, VALID_PNG_BUFFER } from './fixtures/media.ts';

test('finished storyboards run from the source and its linked video without rewriting', async t => {
  const executablePath = resolveChromeBinary();
  const webDistDir = String(getEnvironmentData('production-web') ?? 'web/dist');
  if (!executablePath || !existsSync(join(webDistDir, 'index.html'))) return t.skip('Requires Chrome and web build');
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  if (!ffmpeg || !ffprobe) return t.skip('Requires FFmpeg');
  const dir = await mkdtemp(join(tmpdir(), 'independent-browser-'));
  const fixture = manageOpenDesignFixture(t, dir);
  fixture.setEnvironment({ HOME: dir, USERPROFILE: dir, TMP: dir, TEMP: dir, OPENTV_HOME: dir, OPENTV_TELEMETRY: '0',
    OPENTV_PROJECTS_DIR: dir, OPENTV_PI_AGENT: '0', CLAUDE_CONFIG_DIR: dir, FFMPEG_PATH: ffmpeg, FFPROBE_PATH: ffprobe });
  const server = await createServer({ webDistDir, projectsDir: dir, configPath: join(dir, 'config.json'),
    enableWatcher: false, writeRuntimeState: false, templatesPath: join(dir, 'templates.json') });
  fixture.trackStudio(server);
  const providerId = 'local-minimax-h3';
  await server.providers.upsertProvider({ id: 'opendesign-account', enabled: false });
  await server.providers.upsertProvider({ id: providerId, kind: 'local-video', name: 'H3 fixture', enabled: true,
    baseUrl: 'http://127.0.0.1:1', notes: 'engine=comfyui;ref2va=companion' });
  await server.providers.updateUserSettings({ preferRunPodH3: true });
  const requests: number[] = [];
  t.mock.method(server.providers, 'generateText', async () => assert.fail('Unexpected writer'));
  t.mock.method(server.providers, 'generateVideo', async (input: { duration: number; model: string; prompt: string }) => {
    assert.equal(input.model, 'local/minimax-h3-ref2va');
    assert.match(input.prompt, /<Picture 1>/);
    requests.push(input.duration);
    return { modelId: input.model, providerId, outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
  });
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  for (const type of ['director', 'script'] as const) {
    requests.length = 0;
    const { project, canvas } = await server.store.createProject({ name: 'Lake ' + type });
    await server.agentRuntime.createSession(project.id, { agentId: 'opentv-native', modelId: 'test', mode: 'auto' });
    const ids = [project.id, canvas.id] as const;
    const times = type === 'script' ? [3, 12, 15] : [5, 6, 7, 7, 7];
    const image = await server.store.saveAssetBuffer(project.id, { filename: 'lake.png', buffer: VALID_PNG_BUFFER, kind: 'image' });
    await server.store.addNode(...ids, { type, id: type, position: { x: 0, y: 0 }, data: {
      label: type, status: 'completed', scriptTreatment: 'normal', prompt: 'Lake', outputText: 'Lake', inputAssets: [image],
      scriptShots: times.map((durationSec, i) => ({ id: 'cut' + i, index: i + 1, durationSec, title: 'View ' + i,
        scene: 'Lake', visualPrompt: 'Lake ' + i, motionPrompt: 'Gentle waves' })),
    } });
    await server.store.addNode(...ids, { type: 'video', id: 'old', position: { x: 500, y: 0 },
      data: { label: 'Old video', providerId, model: 'local/minimax-h3-ref2va', resolution: '480p',
        mode: 'reference-to-video', durationSec: 5, videoTreatment: 'normal' } });
    await server.store.connectNodes(...ids, { source: type, target: 'old' });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    page.setDefaultTimeout(8000);
    await page.setRequestInterception(true);
    page.on('request', request => {
      const target = new URL(request.url());
      if (target.origin !== url) return request.abort();
      if (target.pathname === '/api/agents') return request.respond({ contentType: 'application/json', body: '{"agents":[]}' });
      return request.continue();
    });
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id + '?lang=zh-CN', { waitUntil: 'networkidle2' });
    const id = type === 'script' ? 'old' : type;
    const card = '.react-flow__node[data-id="' + id + '"]';
    await page.waitForSelector(card);
    await page.$eval(card, el => (el as HTMLElement).click());
    const selector = '[data-testid="storyboard-mode"]';
    await page.waitForSelector(selector);
    await page.select(selector, 'independent');
    const run = '[data-testid="independent-run"]';
    await page.waitForSelector(run);
    assert.equal(requests.length, 0);
    const screenshots = browserTestConfig.screenshots;
    if (screenshots) {
      await mkdir(screenshots, { recursive: true });
      await page.screenshot({ path: join(screenshots, type + '.png') });
    }
    await page.$eval(type === 'script' ? '[data-testid="dock-run-btn"]' : run, el => (el as HTMLElement).click());
    try {
      await t.waitFor(async () => {
        const current = await server.store.getCanvas(...ids);
        assert.equal(current.nodes.filter(n => n.type === 'video').length, times.length + 1);
        assert.equal(current.nodes.find(n => n.type === 'editor')?.data.status, 'completed');
      }, { timeout: 15000 });
    } catch (error) {
      console.error((await server.store.getCanvas(...ids)).nodes.map(n => [n.id, n.data.status, n.data.errorMessage]));
      console.error(await page.evaluate(() => document.body.innerText.slice(-1200)));
      throw error;
    }
    assert.deepEqual(requests.toSorted((a, b) => a - b), times);
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.react-flow__node[data-id="story-editor-' + type + '"]');
    if (screenshots) await page.screenshot({ path: join(screenshots, type + '-graph.png') });
    await page.$eval(card, el => (el as HTMLElement).click());
    await page.waitForSelector(run);
    await page.$eval(run, el => (el as HTMLElement).click());
    await t.waitFor(async () => {
      const current = await server.store.getCanvas(...ids);
      assert.equal(current.nodes.length, times.length + 3);
      assert.equal(current.nodes.find(n => n.type === 'editor')?.data.takeHistory?.length, 2);
    }, { timeout: 15000 });
    assert.equal(requests.length, times.length);
    await page.close();
  }
});
