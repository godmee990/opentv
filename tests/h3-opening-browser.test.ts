import { VALID_PNG_BUFFER } from './fixtures/media.ts';
import { openingFixture } from './fixtures/h3-opening.ts';
import assert from 'node:assert/strict';
import { getEnvironmentData } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { browserTestConfig, resolveChromeBinary } from './helpers/browser.ts';

test('H3 opening controls show and save the actual input order', async t => {
  const executablePath = resolveChromeBinary();
  const webDistDir = String(getEnvironmentData('production-web') ?? 'web/dist');
  if (!executablePath || !existsSync(join(webDistDir, 'index.html'))) return t.skip('Requires Chrome and web build');
  const dir = await mkdtemp(join(tmpdir(), 'production-browser-'));
  const fixture = manageOpenDesignFixture(t, dir);
  fixture.setEnvironment({ HOME: dir, USERPROFILE: dir, TMP: dir, TEMP: dir, OPENTV_HOME: dir, OPENTV_TELEMETRY: '0',
    OPENTV_PROJECTS_DIR: dir, OPENTV_PI_AGENT: '0' });
  const server = await createServer({ webDistDir, projectsDir: dir, configPath: join(dir, 'config.json'),
    enableWatcher: false, writeRuntimeState: false, templatesPath: join(dir, 'templates.json') });
  fixture.trackStudio(server);
  const { project, canvas } = await server.store.createProject({ name: 'Production fixture' });
  await server.agentRuntime.createSession(project.id, { agentId: 'opentv-native', modelId: 'test', mode: 'auto' });
  const provider = { id: 'local-minimax-h3', name: 'H3', enabled: true, kind: 'local-video' as const,
    baseUrl: 'https://bridge.example.test', notes: 'engine=comfyui;ref2va=companion' };
  await server.providers.upsertProvider(provider);
  const models = await server.providers.listModels({ providerId: provider.id });
  t.mock.method(server.providers, 'listModels', async () => models);
  t.mock.method(server.providers, 'listProviders', async () => [provider]);
  t.mock.method(server.providers, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
  await server.providers.updateUserSettings({ preferRunPodH3: true });
  const { nodes, edges } = openingFixture().canvas;
  for (const n of nodes) {
    const asset = n.data.outputAssets?.[0];
    if (asset) await writeFile(join(project.rootDir, asset.relativePath), VALID_PNG_BUFFER);
  }
  await server.store.updateCanvas(project.id, canvas.id, { nodes, edges });
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.setDefaultTimeout(7000);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.origin !== url) return request.abort();
    if (target.pathname === '/api/agents') return request.respond({ contentType: 'application/json', body: '{"agents":[]}' });
    return request.continue();
  });
  await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id + '?lang=zh-CN', { waitUntil: 'networkidle2' });
  const card = '.react-flow__node[data-id="v"]';
  await page.waitForSelector(card);
  await page.$eval(card, el => (el as HTMLElement).click());
  const choice = '[data-testid="h3-opening"]';
  const dialog = '[data-testid="storyboard-preview"]';
  await page.waitForSelector(choice);
  for (const mode of ['reference-to-video', 'image-to-video', 'reference-to-video']) {
    await page.select(choice, mode);
    await page.click('[data-testid="storyboard-preview-open"]');
    await page.waitForSelector(dialog + '[open]');
    assert.equal(await page.$$eval('.otv-dock-ref-thumb', items => items.length), mode === 'image-to-video' ? 1 : 3);
    const text = await page.$eval(dialog, el => el.textContent ?? '');
    assert.ok(text.includes('Shot 7 | Summer'));
    assert.ok(text.includes('Summer rain.'));
    assert.equal(text.includes('Character reference | Mina'), mode === 'reference-to-video');
    assert.equal(text.includes('defines the opening scene'), mode === 'reference-to-video');
    if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, mode + '.png') });
    await page.click(dialog + ' button');
  }
  assert.equal(server.executor.listJobs(project.id).length, 0);
});
