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
  const events = ['A train arrives.', 'A lantern turns on.', 'A bell rings.'];
  const seconds = [3, 12, 15];
  const timed = events.map((event, i) => '**【场景' + (i + 1) + '：Station，' + seconds[i] + '秒】**\n\n' + event).join('\n\n');
  let outcome = 'missing';
  let stalled = Promise.withResolvers<void>();
  t.mock.method(server.providers, 'generateText', async (input: { messages: { content: string }[]; model: string; providerId: string }) => {
    assert.equal(input.model, model);
    assert.equal(input.providerId, providerId);
    assert.match(input.messages[0].content, /"plotPreserved":true/);
    requests.push(input.messages[0].content);
    if (outcome === 'stalled') {
      await stalled.promise;
      return { modelId: model, providerId, content: '{"plotPreserved":true,"shots":[]}' };
    }
    if (outcome === 'freeform' || outcome === 'changed') {
      assert.match(input.messages[1].content, /\[P3\] A bell rings\./);
      return { modelId: model, providerId, content: JSON.stringify({ plotPreserved: true, shots: [
        { sourceIndices: [1, 2], scene: 'Platform', durationSec: 5 },
        { sourceIndices: [3], scene: 'Bell', durationSec: 4, storyEvent: outcome === 'changed' ? 'No bell.' : undefined },
      ] }) };
    }
    if (outcome === 'refusal') return { modelId: model, providerId, content: '{"refusal":true}' };
    if (outcome === 'timed') {
      assert.match(input.messages[0].content, /"sourceIndex":3/);
      return { modelId: model, providerId, content: JSON.stringify({ plotPreserved: true, totalDurationSec: 30,
        shots: seconds.map((durationSec, i) => ({ sourceIndex: i + 1, durationSec, scene: 'Platform', camera: 'Dolly' })) }) };
    }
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
  const ids = [project.id, canvas.id] as const;
  for (const type of types) {
    await server.store.updateNode(...ids, type, { data: { prompt: timed, status: 'running', lastJobId: 'lost-' + type } });
  }
  await page.reload({ waitUntil: 'networkidle2' });
  for (const type of types) {
    const card = '.react-flow__node[data-id="' + type + '"]';
    const error = card + ' .otv-node-error-summary';
    await page.waitForSelector(error);
    assert.match(await page.$eval(error, el => el.textContent ?? ''), /中断/);
    await page.$eval(card, el => (el as HTMLElement).click());
    const run = '[data-testid="dock-run-btn"]';
    await page.waitForSelector(run);
    outcome = 'timed';
    await page.click(run);
    const saved = async () => (await server.store.getCanvas(...ids)).nodes.find(n => n.id === type)!.data;
    await t.waitFor(async () => assert.equal((await saved()).status, 'completed'));
    const result = await saved();
    assert.equal(result.scriptDurationSec, 30);
    assert.deepEqual(result.scriptShots?.map(s => s.storyEvent), events);
    assert.deepEqual(result.scriptShots?.map(s => s.durationSec), seconds);
    assert.equal(result.scriptShots?.[0].camera, 'Dolly');
    await page.waitForSelector(error, { hidden: true });
    if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, type + '-timed.png') });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector(card);
    await page.$eval(card, el => (el as HTMLElement).click());
    outcome = 'refusal';
    await page.waitForSelector(run + ':not([disabled])');
    await page.click(run);
    await t.waitFor(async () => assert.equal((await saved()).status, 'error'), { timeout: 5000 });
    await page.waitForSelector(error);
    assert.match(await page.$eval(error, el => el.textContent ?? ''), /拒绝/);
    assert.deepEqual((await saved()).scriptShots, result.scriptShots);
  }
  await page.click('[data-testid="import-source-shots"]');
  await t.waitFor(async () => assert.equal((await server.store.getCanvas(...ids)).nodes.length, 3));
  const draft = (await server.store.getCanvas(...ids)).nodes.find(n => n.data.mode === 'manual')!;
  assert.deepEqual(draft.data.scriptShots?.map(s => s.storyEvent), events);
  assert.equal(draft.data.status, 'idle');
  assert.equal(requests.length, 6);
  t.mock.method(server.providers, 'decideWriting', async () => ({ route: 'sensitive', confidence: 1 }));
  await server.store.updateNode(...ids, 'director', { data: { prompt: events.join('\n\n'), scriptTreatment: 'auto' } });
  await page.reload({ waitUntil: 'networkidle2' });
  const director = '.react-flow__node[data-id="director"]';
  await page.waitForSelector(director);
  await page.$eval(director, el => (el as HTMLElement).click());
  outcome = 'freeform';
  await page.waitForSelector('[data-testid="dock-run-btn"]');
  await page.click('[data-testid="dock-run-btn"]');
  const readDirector = async () => (await server.store.getCanvas(...ids)).nodes.find(n => n.id === 'director')!.data;
  await t.waitFor(async () => assert.equal((await readDirector()).status, 'completed'), { timeout: 5000 });
  const freeform = await readDirector();
  assert.equal(freeform.scriptDecision, 'sensitive');
  assert.deepEqual(freeform.scriptShots?.map(s => s.storyEvent), [events.slice(0, 2).join('\n\n'), events[2]]);
  outcome = 'changed';
  await assert.rejects(server.executor.runNode(...ids, 'director'), /shot 2/);
  assert.deepEqual((await readDirector()).scriptShots, freeform.scriptShots);
  await page.close();
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn: () => void, ms: number, ...args: unknown[]) =>
    schedule(fn, ms === 120_000 ? 500 : ms, ...args));
  outcome = 'stalled';
  for (const type of types) {
    const saved = async () => (await server.store.getCanvas(...ids)).nodes.find(n => n.id === type)!.data;
    const before = await saved();
    const jobId = 'stall-' + type;
    stalled = Promise.withResolvers<void>();
    const pending = server.executor.runNode(...ids, type, { jobId });
    const rejected = assert.rejects(pending, type === 'script' ? /timed out/ : /cancelled/);
    await t.waitFor(async () => assert.equal((await saved()).status, 'running'));
    const projectView = await server.app.request('/api/projects/' + project.id);
    const view = await projectView.json() as { activeCanvas: typeof canvas };
    assert.equal(view.activeCanvas.nodes.find(n => n.id === type)?.data.status, 'running');
    if (type === 'director') assert.ok(server.executor.cancelJob(jobId));
    await rejected;
    assert.equal(server.executor.getJob(jobId)?.status, type === 'script' ? 'error' : 'cancelled');
    assert.ok(!server.executor.isNodeRunning(...ids, type));
    stalled.resolve();
    assert.deepEqual((await saved()).scriptShots, before.scriptShots);
  }
});
