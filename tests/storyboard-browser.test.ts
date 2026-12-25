import assert from 'node:assert/strict';
import { getEnvironmentData } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { browserTestConfig, resolveChromeBinary } from './helpers/browser.ts';

test('sensitive script and director show the failing field without exposing writer text', async t => {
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
  const brief = 'A lantern turns on.';
  const model = 'google/gemini-3-flash-preview';
  const providerId = 'openrouter';
  t.mock.method(server.providers, 'listModels', async () => [{ id: model, providerId, kind: 'text', name: 'Writer' }]);
  t.mock.method(server.providers, 'listProviders', async () => [{ id: providerId, enabled: true, hasApiKey: true, kind: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', name: 'OpenRouter' }]);
  t.mock.method(server.providers, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
  const requests: string[] = [];
  t.mock.method(server.providers, 'generateText', async (input: { messages: { content: string }[]; model: string; providerId: string }) => {
    assert.equal(input.model, model);
    assert.equal(input.providerId, providerId);
    assert.match(input.messages[0].content, /"plotPreserved":true/);
    requests.push(input.messages[0].content);
    return { modelId: model, providerId, content: JSON.stringify({ plot_preserved: true, storyboard: {
      shots: [{ scene: 'private reply', duration_sec: 3 }] } }) };
  });
  const types = ['script', 'director'] as const;
  for (const [i, type] of types.entries()) {
    await server.store.addNode(project.id, canvas.id, { type, id: type, position: { x: 500 * i, y: 100 },
      data: { prompt: brief, label: type, scriptTreatment: 'sensitive', model, providerId, autoCreateWorkflow: false } });
  }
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
  for (const type of types) {
    const card = '.react-flow__node[data-id="' + type + '"]';
    await page.waitForSelector(card);
    await page.$eval(card, el => (el as HTMLElement).click());
    const run = '[data-testid="dock-run-btn"]';
    await page.waitForSelector(run);
    await page.click(run);
    await page.waitForSelector(card + ' .otv-node-error-summary');
    const message = await page.$eval(card + ' .otv-node-error-summary', el => el.textContent ?? '');
    assert.match(message, /storyEvent/);
    assert.doesNotMatch(message, /private reply/);
    if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, type + '.png') });
  }
  assert.equal(requests.length, 2);
});
