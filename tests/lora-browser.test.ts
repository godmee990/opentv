import { checkDirectorConflict, composeDirectorShot, checkDirectorTools, checkStoryboardVideo } from './helpers/director-library.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mockPod, workflow } from './fixtures/fl-lora.ts';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { browserTestConfig, resolveChromeBinary } from './helpers/browser.ts';
import { catalog, recordInstall, syncFiles } from '../server/lora-library.ts';
import { readCard } from '../server/lora-source.ts';
import type { VideoGenerationRequest } from '../server/providers/store.ts';
import { makeValidPng, VALID_MP4_BUFFER, VALID_PNG_BUFFER } from './fixtures/media.ts';

async function setupH3(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'lora-ui-'));
  const fixture = manageOpenDesignFixture(t, root);
  fixture.setEnvironment({ HOME: root, USERPROFILE: root, TMP: root, TEMP: root, OPENTV_HOME: root, OPENTV_LOCAL_H3_WORKFLOW: workflow,
    OPENTV_PROJECTS_DIR: root, OPENTV_TELEMETRY: '0', OPENTV_DESKTOP_APP: '1', OPENTV_PI_AGENT: '0', CLAUDE_CONFIG_DIR: root });
  const server = await createServer({ webDistDir: 'web/dist', projectsDir: root, configPath: join(root, 'config.json'),
    enableWatcher: false, writeRuntimeState: false, templatesPath: join(root, 'templates.json') });
  fixture.trackStudio(server);
  const file = { ...readCard('# Sky\n**Model Type**: LORA\n**Base Model**: MiniMax H3\n**Trigger Words**: Cloud'),
    model: '1', version: '2', id: 'a'.repeat(64), sha256: 'b'.repeat(64), revision: 'c'.repeat(40), path: '1/2/sky.safetensors', size: 42 };
  const variant = { ...file, id: 'd'.repeat(64), path: '1/2/sky2.safetensors' };
  syncFiles(root, [file, variant]);
  recordInstall(root, 'test/disk', file, 'sky.safetensors');
  const providerId = 'local-minimax-h3';
  await server.providers.upsertProvider({ id: 'opendesign-account', enabled: false });
  await server.providers.upsertProvider({ id: providerId, kind: 'local-video', name: 'H3', enabled: true,
    baseUrl: 'http://127.0.0.1:1', notes: 'engine=comfyui;ref2va=companion' });
  await server.providers.updateUserSettings({ preferRunPodH3: true });
  const { project, canvas } = await server.store.createProject({ name: 'Lake' });
  await server.agentRuntime.createSession(project.id, { agentId: 'opentv-native', modelId: 'test', mode: 'auto' });
  const image = await server.store.saveAssetBuffer(project.id, { filename: 'sky.png', buffer: VALID_PNG_BUFFER, kind: 'image' });
  return { root, fixture, server, file, variant, providerId, project, canvas, image };
}

test('desktop library persists ratings and the video picker dispatches only after approval', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Chrome and web build');
  const { root, fixture, server, file, variant, providerId, project, canvas, image } = await setupH3(t);
  await server.store.addNode(project.id, canvas.id, { type: 'video', id: 'sky', position: { x: 0, y: 0 },
    data: { label: 'Sky', model: 'local/minimax-h3-ref2va', providerId, mode: 'reference-to-video', durationSec: 3,
      resolution: '480p', videoTreatment: 'normal', prompt: 'Lake', inputAssets: [{ ...image, role: 'reference' }] } });
  const seeds: number[] = [];
  const mockVideo = t.mock.method(server.providers, 'generateVideo', async (input: { model: string; extraParams: { seed: number } }) => {
    seeds.push(input.extraParams.seed);
    return { modelId: input.model, providerId, outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
  });
  const { url } = await server.listen(0, '127.0.0.1');
  assert.equal((await fetch(url + '/api/loras')).status, 401);
  assert.equal((await fetch(url + '/api/loras/draft', { method: 'POST' })).status, 401);
  const browser = await fixture.launchBrowser({ executablePath, pipe: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.setViewport({ width: 1440, height: 900 });
  await page.setRequestInterception(true);
  let picker = false;
  let transfer = false;
  const finishInstall = Promise.withResolvers<void>();
  const model = 'demo/text';
  const draft = { name: '晨光', description: '适合表现清晨柔和的光线。', tags: '朝霞, 薄雾', example: 'Cloud, 远山倒映在湖面。' };
  const requests: unknown[] = [];
  let catalogs = 0;
  let available = true;
  const release = Promise.withResolvers<void>();
  page.on('request', async request => {
    const target = new URL(request.url());
    if (target.origin !== url) return request.abort();
    if (target.pathname === '/api/model-lab/models') {
      catalogs++;
      return request.respond({ contentType: 'application/json', body: JSON.stringify({
        configured: true, models: [
          ...(available ? [{ id: model, name: 'Sky', free: true, parameters: ['response_format'] }] : []),
          { id: 'demo/paid', prices: [1, 2], parameters: ['response_format'] },
          { id: 'demo/other', parameters: ['response_format'] },
        ],
      }) });
    }
    if (target.pathname === '/api/loras/draft') {
      requests.push(JSON.parse(request.postData()!));
      await release.promise;
      return request.respond({ contentType: 'application/json', body: JSON.stringify({ draft }) });
    }
    if (target.pathname === '/api/agents') return request.respond({ contentType: 'application/json', body: '{"agents":[]}' });
    if (picker && target.pathname.startsWith('/api/loras')) {
      if (target.pathname.endsWith('/install')) {
        transfer = true;
        await finishInstall.promise;
      }
      const data = catalog(root, 'test/disk');
      const progress = { phase: 'downloading' as const, bytes: 21 };
      if (transfer) Object.assign(data.files[1], { progress });
      const body = target.pathname.endsWith('/progress') ? (transfer ? [{ ...variant, progress }] : []) : { ...data, podReady: true };
      return request.respond({ contentType: 'application/json', body: JSON.stringify(body) });
    }
    return request.continue({ headers: { ...request.headers(), 'X-OpenTV-Token': server.apiToken! } });
  });
  try {
    await page.goto(url + '/loras?lang=zh-CN', { waitUntil: 'networkidle2' });
    await page.waitForSelector('textarea[name=notes]');
    await page.type('textarea[name=notes]', 'Clear sky');
    await page.click('article form .lr-row button:nth-of-type(3)');
    await page.click('article button[type=submit]');
    await t.waitFor(() => assert.equal(catalog(root).files[0].personal?.grade, 'excellent'));
    await page.reload({ waitUntil: 'networkidle2' });
    assert.equal(await page.$eval('textarea[name=notes]', el => (el as HTMLTextAreaElement).value), 'Clear sky');
    await page.select('article select', variant.id);
    assert.equal(await page.$eval('textarea[name=notes]', el => (el as HTMLTextAreaElement).value), '');
    await page.select('article select', file.id);
    await page.click('article form .lr-row button:nth-of-type(4)');
    await page.focus('textarea[name=notes]');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.click('article button[type=submit]');
    await t.waitFor(() => {
      const notes = catalog(root).files[0].personal;
      assert.equal(notes?.grade, undefined);
      assert.equal(notes?.notes, '');
    });
    assert.equal(catalogs, 0);
    const generate = async () => {
      await page.click('.lr-draft button.primary');
      await page.waitForSelector('.lr-draft select');
      await page.select('.lr-draft select', 'demo/paid');
      assert.match(await page.$eval('.lr-draft strong', el => el.textContent), /1 \/ 2/);
      await page.select('.lr-draft select', 'demo/other');
      assert.match(await page.$eval('.lr-draft strong', el => el.textContent), /价格未知|Price unknown/);
      await page.type('.lr-draft input', 'sky');
      await page.select('.lr-draft select', model);
      assert.match(await page.$eval('.lr-draft strong', el => el.textContent), /免费|Free/);
      await page.click('.lr-draft button.primary');
    };
    await generate();
    await t.waitFor(() => assert.equal(requests.length, 1));
    assert.equal(await page.$eval('.lr-draft button.primary', el => (el as HTMLButtonElement).disabled), true);
    await page.type('textarea[name=notes]', '松林');
    await page.click('article form .lr-row button:nth-of-type(2)');
    await page.type('textarea[name=name]', '手写');
    await page.focus('article select');
    await page.select('article select', variant.id);
    assert.equal(await page.$eval('article select', el => document.activeElement === el), true);
    release.resolve();
    assert.equal(await page.$('.lr-draft textarea'), null);
    assert.equal(await page.$eval('textarea[name=name]', el => el.value), '');
    await page.select('article select', file.id);
    assert.equal(await page.$eval('textarea[name=notes]', el => el.value), '');
    await page.type('textarea[name=notes]', '松林');
    await page.click('article form .lr-row button:nth-of-type(2)');
    await page.type('textarea[name=name]', '手写');
    await page.click('.lr-draft button.primary');
    await page.waitForSelector('.lr-draft select');
    assert.equal(await page.$eval('.lr-draft select', el => el.value), model);
    await page.click('.lr-draft button.primary');
    await page.waitForFunction(name => document.querySelector<HTMLTextAreaElement>('textarea[name=name]')?.value === name, {}, draft.name);
    for (const [key, value] of Object.entries(draft)) {
      assert.equal(await page.$eval('textarea[name=' + key + ']', el => (el as HTMLTextAreaElement).value), value);
    }
    if (browserTestConfig.screenshots) {
      await page.$eval('article', el => { el.scrollTop = 0; });
      await page.screenshot({ path: join(browserTestConfig.screenshots, 'lora-draft.png') });
    }
    assert.deepEqual(requests, Array(2).fill({ id: file.id, revision: file.revision, model }));
    await page.focus('textarea[name=name]');
    await page.keyboard.press('End');
    await page.keyboard.type('湖');
    const editedName = draft.name + '湖';
    assert.equal(catalog(root).files[0].personal?.example, '');
    assert.equal(await page.$eval('textarea[name=name]', el => el.value), editedName);
    await page.click('article button[type=submit]');
    await t.waitFor(() => assert.equal(catalog(root).files[0].personal?.name, editedName));
    assert.equal(catalog(root).files[0].personal?.notes, '松林');
    assert.equal(catalog(root).files[0].personal?.grade, 'good');
    syncFiles(root, [{ ...file, revision: 'e'.repeat(40) }, variant]);
    await page.reload({ waitUntil: 'networkidle2' });
    await page.type('.lora input[type=search]', '远山 松林 cloud');
    await page.select('.lora select', '朝霞');
    assert.equal(await page.$$eval('aside button[aria-pressed]', rows => rows.length), 1);
    assert.equal(await page.$eval('textarea[name=description]', el => el.value), draft.description);
    assert.equal(catalog(root).files[1].personal, undefined);
    await page.click('.lr-draft button.primary');
    await page.waitForSelector('.lr-draft select');
    assert.equal(await page.$eval('.lr-draft select', el => el.value), model);
    available = false;
    await page.select('article select', variant.id);
    await page.click('.lr-draft button.primary');
    await page.waitForSelector('.lr-draft select');
    assert.equal(await page.$eval('.lr-draft select', el => el.value), '');
    assert.equal(await page.$eval('.lr-draft button.primary', el => (el as HTMLButtonElement).disabled), true);
    assert.match(await page.$eval('.lr-draft [role=alert]', el => el.textContent), /不可用/);
    assert.equal(catalogs, 4);
    picker = true;
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('article .lr-installed');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      const colors = await page.$$eval('.lr-installed', nodes => nodes.map(node => getComputedStyle(node).color));
      assert.equal(colors.length, 2);
      for (const color of colors) {
        const [r, g, b] = color.match(/\d+/g)!.map(Number);
        assert.ok(r > g + 45 && r > b + 45, color);
      }
    }
    const shot = async (name: string) => {
      if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, name + '.png') });
    };
    await shot('installed');
    await page.select('article select', variant.id);
    await page.type('textarea[name=name]', 'temporary');
    await page.click('[data-testid=lora-install]');
    await page.waitForSelector('article progress[value="21"]');
    await shot('progress');
    assert.match(await page.$eval('article', el => el.innerText), /50%/);
    assert.equal(catalog(root).files[1].personal, undefined);
    await page.select('article select', file.id);
    assert.equal(await page.$('article progress'), null);
    assert.ok(await page.$('article .lr-installed'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('article select');
    await page.select('article select', variant.id);
    await page.waitForSelector('article progress[value="21"]');
    assert.equal(await page.$eval('textarea[name=name]', el => el.value), '');
    transfer = false;
    finishInstall.resolve();
    await page.waitForSelector('article progress', { hidden: true });
    const secondFile = { ...variant, sha256: 'f'.repeat(64) };
    syncFiles(root, [{ ...file, revision: 'e'.repeat(40) }, secondFile]);
    recordInstall(root, 'test/disk', secondFile, 'sky2.safetensors');
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id + '?lang=zh-CN', { waitUntil: 'networkidle2' });
    await page.$eval('.react-flow__node[data-id="sky"]', el => (el as HTMLElement).click());
    const cameraLora = '[data-testid=dock-visual-quick-strip] > .otv-dock-visual-card + [data-testid=lora-picker]';
    await page.waitForSelector(cameraLora);
    await page.click('[data-testid=lora-picker]');
    await page.waitForSelector('dialog.lora select option[value="' + file.id + '"]');
    await page.type('dialog.lora input[type=search]', '雨林');
    assert.equal(await page.$('dialog.lora select option[value="' + file.id + '"]'), null);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.type('dialog.lora input[type=search]', '远山 松林 朝霞');
    assert.equal(requests.length, 2);
    assert.match(await page.$eval('dialog.lora small[role=status]', el => el.textContent), /晨光/);
    if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'lora-picker.png') });
    assert.equal(await page.$$eval('dialog.lora select:first-of-type option[value]:not([value=""])', rows => rows.length), 1);
    await page.select('dialog.lora select', file.id);
    await page.waitForSelector('.lr-card');
    assert.equal(await page.$eval('.lr-example pre', el => el.textContent), draft.example);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async (text: string) => { document.title = text; } },
    }));
    await page.click('.lr-example button');
    assert.equal(await page.title(), draft.example);
    assert.match(await page.$eval('dialog.lora > pre', el => el.textContent), /^Lake/);
    await page.focus('dialog.lora input[type=search]');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.waitForSelector('dialog.lora select option[value="' + secondFile.id + '"]');
    await page.select('dialog.lora select', secondFile.id);
    assert.deepEqual(await page.$$eval('.lr-example pre', nodes => nodes.map(n => n.textContent)), [draft.example, 'Cloud, Sky']);
    await page.click('.lr-card + .lr-card > .lr-row button:last-child');
    assert.equal(await page.$eval('dialog.lora button.primary', el => (el as HTMLButtonElement).disabled), true);
    await t.waitFor(async () => {
      const stored = await server.store.getCanvas(project.id, canvas.id);
      assert.equal(stored.nodes.find(n => n.id === 'sky')?.data.loras?.[0].id, file.id);
    }, { timeout: 8000 });
    await page.click('dialog.lora > label input');
    await page.waitForSelector('dialog.lora button.primary:enabled');
    await page.click('dialog.lora button.primary');
    await page.waitForSelector('[data-testid=review-run]');
    assert.equal(seeds.length, 0);
    await page.click('[data-testid=review-run]');
    await t.waitFor(() => assert.equal(seeds.length, 2), { timeout: 9000 });
    assert.equal(seeds[0], seeds[1]);
    mockVideo.mock.restore();
    await page.goto('about:blank');
    const graphs = mockPod(t, ['sky.safetensors']);
    await writeFile(join(root, 'lora-runpod.json'), JSON.stringify({
      pod: 'test', volume: 'disk', login: 'test-user', identity: join(root, 'key'), projectsRoot: root,
    }));
    await server.providers.upsertProvider({ id: providerId, baseUrl: 'https://test-8188.proxy.runpod.net' });
    const next = await server.store.createProject({ name: 'Blank' });
    await server.agentRuntime.createSession(next.project.id, { agentId: 'opentv-native', modelId: 'test', mode: 'auto' });
    await page.setViewport({ width: 720, height: 900 });
    await page.goto(url + '/projects/' + next.project.id + '/canvas/' + next.canvas.id + '?lang=zh-CN', { waitUntil: 'networkidle2' });
    await page.click('button[title*="参考图生成视频"]');
    await page.waitForSelector('.react-flow__node');
    await page.$eval('.react-flow__node', el => (el as HTMLElement).click());
    await page.waitForSelector(cameraLora, { visible: true });
    await page.click('.otv-flow-wrap [contenteditable=true]');
    await page.keyboard.type('Lake');
    await page.select('[data-testid=dock-video-treatment]', 'sensitive');
    await shot('narrow');
    assert.ok(await page.$eval(cameraLora, el => {
      const r = el.getBoundingClientRect();
      const camera = el.previousElementSibling!.getBoundingClientRect();
      return r.left >= camera.right && Math.abs(r.top - camera.top) < 2 && r.right <= innerWidth &&
        el.contains(document.elementFromPoint(r.right - 4, r.top + r.height / 2));
    }));
    await page.setViewport({ width: 1440, height: 1000 });
    await page.waitForFunction(() => document.querySelector('.otv-param-dock')!.getBoundingClientRect().width > 500);
    await shot('fresh');
    await page.click('[data-testid=lora-picker]');
    await page.waitForSelector('dialog.lora select option[value="' + file.id + '"]');
    await page.select('dialog.lora select', file.id);
    await page.click('dialog.lora .lr-card label:last-of-type input');
    assert.equal(await page.$('dialog.lora button.primary'), null);
    await shot('selector');
    await page.click('dialog.lora header button');
    await page.click('[data-testid=dock-run-btn]');
    await page.waitForSelector('[data-testid=review-run]');
    assert.equal(graphs.length, 0);
    await page.click('[data-testid=review-run]');
    await t.waitFor(() => assert.equal(graphs.length, 1), { timeout: 8000 }).catch(async error => {
      const {data} = (await server.store.getCanvas(next.project.id, next.canvas.id)).nodes[0];
      console.error(data.status, data.mode, data.errorMessage);
      throw error;
    });
    assert.match(String(graphs[0].video.inputs.prompt), /Lake, Cloud/);
    assert.equal(graphs[0].video.inputs.first_frame, undefined);
    assert.equal(graphs[0][1].inputs.lora_name, 'sky.safetensors');
    assert.deepEqual(graphs[0].turbo.inputs.model, ['1', 0]);
  } catch (error) {
    if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'error.png') });
    console.error(await page.evaluate(() => document.body.innerText.slice(-800)));
    throw error;
  }
});

test('H3 switches a first frame to ordered references, reloads and reviews both images with LoRA', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Chrome and web build');
  const { fixture, server, file, providerId, project, canvas, image } = await setupH3(t);
  const blue = makeValidPng(0, 10, 220);
  const second = await server.store.saveAssetBuffer(project.id, { filename: 'forest.png', kind: 'image', buffer: blue });
  for (const [id, asset, x] of [['Lake', image, 330], ['Forest', second, 0]] as const) {
    await server.store.addNode(project.id, canvas.id, { type: 'image', id, position: { x, y: 0 },
      data: { label: id, outputAssets: [asset], status: 'completed' } });
  }
  await server.store.addNode(project.id, canvas.id, { type: 'video', id: 'sky', position: { x: 660, y: 0 },
    data: { label: 'Sky', mode: 'image-to-video', model: 'local/minimax-h3-fl2va', providerId, prompt: 'Lake @[sky.png]',
      seed: 2364, durationSec: 8, aspectRatio: '9:16', resolution: '480p', videoTreatment: 'sensitive',
      loras: [{ id: file.id, revision: file.revision, sha256: file.sha256, triggers: file.triggers,
        name: 'sky.safetensors', strength: 0.8, enabled: true, insert: true }] } });
  await server.store.connectNodes(project.id, canvas.id, { source: 'Lake', target: 'sky',
    sourceHandle: 'out_image', targetHandle: 'first_frame' });
  const calls: VideoGenerationRequest[] = [];
  t.mock.method(server.providers, 'generateVideo', async (input: VideoGenerationRequest) => {
    calls.push(input);
    return { modelId: input.model, providerId, outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
  });
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, pipe: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  const errors: unknown[] = [];
  page.on('pageerror', error => errors.push(error));
  await page.setViewport({ width: 1440, height: 1050 });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.origin !== url) return request.abort();
    if (target.pathname === '/api/agents') return request.respond({ contentType: 'application/json', body: '{"agents":[]}' });
    return request.continue({ headers: { ...request.headers(), 'X-OpenTV-Token': server.apiToken! } });
  });
  const mode = '[data-testid=dock-modes-btn]';
  const open = async () => {
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id + '?lang=zh-CN', { waitUntil: 'networkidle2' });
    await page.$eval('.react-flow__node[data-id="sky"]', el => (el as HTMLElement).click());
    await page.waitForSelector(mode);
  };
  await open();
  await page.click(mode);
  await page.waitForSelector('[data-testid=dock-modes-popover] button');
  await page.$$eval('[data-testid=dock-modes-popover] button', buttons =>
    buttons.find(button => button.textContent?.includes('全能参考'))!.click());
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes('全能参考'), {}, mode);
  await page.click('.otv-flow-wrap [contenteditable=true]');
  await page.keyboard.press('End');
  await page.keyboard.type(' @');
  await page.waitForFunction(() => [...document.querySelectorAll('button.otv-mention-item')].some(e => e.textContent?.includes('Forest')));
  await page.$$eval('button.otv-mention-item', buttons => buttons.find(b => b.textContent?.includes('Forest'))!.click());
  await t.waitFor(async () => {
    const saved = await server.store.getCanvas(project.id, canvas.id);
    assert.deepEqual(saved.edges.map(e => e.targetHandle), ['ref_image', 'ref_image']);
    assert.match(saved.nodes.find(n => n.id === 'sky')!.data.prompt!, /Forest/);
  }, { timeout: 8000 });
  await open();
  assert.match(await page.$eval(mode, el => el.textContent), /全能参考/);
  await page.waitForSelector('[data-testid=h3-roles]');
  await page.click('[data-testid=h3-roles]');
  await page.select('[data-testid="h3-role-node:Lake"]', 'character');
  await page.select('[data-testid="h3-role-node:Forest"]', 'character');
  await page.keyboard.press('Escape');
  await t.waitFor(async () => {
    const saved = await server.store.getCanvas(project.id, canvas.id);
    assert.deepEqual(saved.nodes.find(n => n.id === 'sky')!.data.h3ReferenceRoles,
      { 'node:Lake': 'character', 'node:Forest': 'character' });
  }, { timeout: 8000 });
  await open();
  await page.click('[data-testid=dock-run-btn]');
  await page.waitForSelector('[data-testid=review-run]');
  await page.click('[data-testid=h3-preview] summary');
  const preview = await page.$eval('[data-testid=h3-prompt]', el => el.textContent);
  assert.match(preview, /Lake <Picture 1>.*<Picture 2>/);
  assert.match(preview, /same scene/);
  assert.equal(preview.match(/Cloud/g)?.length, 1);
  assert.match(await page.$eval('[data-testid=h3-preview]', el => el.textContent), /sky.safetensors × 0.8.*Turbo × 1.0/s);
  assert.equal(calls.length, 0);
  await page.click('[data-testid=review-run]');
  await t.waitFor(() => assert.equal(calls.length, 1), { timeout: 9000 });
  const [request] = calls;
  assert.equal(request.prompt, preview);
  assert.equal(request.model, 'local/minimax-h3-ref2va');
  assert.equal(request.referenceReview?.protocol, 'h3-companion');
  assert.equal(request.lora?.stack[0].id, file.id);
  assert.equal(request.image, undefined);
  assert.deepEqual(await Promise.all(request.referenceImages!.map(v => typeof v === 'string' ? readFile(v) : v)), [VALID_PNG_BUFFER, blue]);
  assert.deepEqual(errors, []);
});

test('quick tests review lead order, submit once, play back and remove history without deleting the clip', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Chrome and web build');
  const { root, fixture, server, providerId, project, file } = await setupH3(t);
  await writeFile(join(root, 'lora-runpod.json'), JSON.stringify({
    pod: 'test', volume: 'disk', login: 'test-user', identity: join(root, 'key'), projectsRoot: root,
  }));
  await server.providers.upsertProvider({ id: providerId, baseUrl: 'https://test-8188.proxy.runpod.net' });
  await server.providers.updateUserSettings({ preferRunPodH3: false });
  const settings = await server.providers.getUserSettings();
  const calls: VideoGenerationRequest[] = [];
  t.mock.method(server.providers, 'generateVideo', async (input: VideoGenerationRequest) => {
    calls.push(input);
    return { modelId: input.model, providerId, outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
  });
  const blue = makeValidPng(0, 10, 220);
  await writeFile(join(root, 'blue.png'), blue);
  await writeFile(join(root, 'sky.png'), VALID_PNG_BUFFER);
  const { url } = await server.listen(0, '127.0.0.1');
  const endpoint = url + '/api/loras/prepare-test';
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);
  for (const prompt of ['<Picture 1>', '<Picture 0>', '<Picture 2>', '<Picture >', '@[male]', '<Audio 1>']) {
    const body = new FormData();
    for (const [key, value] of Object.entries({ prompt, seed: '1', strength: '1', installed: 'sky.safetensors',
      id: file.id, revision: file.revision })) body.set(key, value);
    if (prompt !== '<Picture 1>') body.set('female', new Blob([new Uint8Array(blue)]), 'blue.png');
    assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'X-OpenTV-Token': server.apiToken! }, body })).status, 400);
  }
  const browser = await fixture.launchBrowser({ executablePath, pipe: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.setViewport({ width: 990, height: 900 });
  await page.setRequestInterception(true);
  const errors: unknown[] = [];
  page.on('pageerror', error => errors.push(error));
  page.on('request', request => {
    if (new URL(request.url()).origin !== url) return request.abort();
    return request.continue({ headers: { ...request.headers(), 'X-OpenTV-Token': server.apiToken! } });
  });
  const model = 'demo/text';
  let checks = 0;
  let companion = 'ready';
  const sent: { model: string; messages: { content: string }[] }[] = [];
  const original = globalThis.fetch;
  t.mock.method(server.providers, 'getAgentProviderApiKey', async () => 'fixture');
  t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    if (String(target) === 'http://127.0.0.1:8199/api/ref2va') {
      return Response.json({ origin: 'https://test-8188.proxy.runpod.net', digestReview: companion === 'ready' });
    }
    if (String(target) === 'https://openrouter.ai/api/v1/models') {
      assert.equal(init.body, undefined);
      assert.equal(new Headers(init.headers).has('authorization'), false);
      return Response.json({ data: [{
        id: model, name: 'Sky writer', pricing: { prompt: '0', completion: '0' },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      }] });
    }
    if (String(target) === 'https://openrouter.ai/api/v1/key') {
      checks++;
      return checks === 1 ? Response.json({ error: { message: 'User not found.' } }, { status: 401 }) : Response.json({ data: { label: 'private' } });
    }
    if (String(target) !== 'https://openrouter.ai/api/v1/chat/completions') return original(target, init);
    sent.push(JSON.parse(String(init.body)));
    if (sent.length === 2) return Response.json({ error: { code: 403, message: 'Access requires additional approval from your organization.',
      metadata: { error_type: 'permission_denied', raw: 'PRIVATE' } } }, { status: 403 });
    if (sent.length <= 3) return new Response(null, { status: [401, 403, 402][sent.length - 1] });
    if (sent.length === 4) return new Response(null, { status: 429 });
    return Response.json({ model, choices: [
      { finish_reason: 'stop', message: { content: 'Lake @[male] meets @[female] by the shore.' } },
    ] });
  });
  const open = '[data-testid=quick-test]';
  const action = '.lr-test button.primary';
  const upload = async (role: string, name: string) => {
    const input = await page.waitForSelector('.lr-test input[name=' + role + ']');
    await (await input!.toElement('input')).uploadFile(join(root, name));
    await page.waitForSelector('.lr-test img[alt="' + name + '"]');
  };
  await page.goto(url + '/?lang=zh-CN', { waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-testid=nav-loras]');
  await page.click('[data-testid=nav-loras]');
  await page.waitForSelector('textarea[name=notes]');
  await page.type('textarea[name=notes]', 'draft');
  await page.type('textarea[name=example]', 'Lake ');
  await page.setViewport({ width: 500, height: 820 });
  await page.click(open);
  await page.waitForSelector('.lr-test fieldset:enabled');
  assert.ok(await page.$eval('.lr-test', el => el.scrollWidth <= el.clientWidth));
  await page.click(action);
  await page.waitForSelector('.lr-test .lr-row > button:not(.primary) + button.primary');
  assert.match(await page.$eval('.lr-test', el => el.textContent), /fl2va/);
  const back = '.lr-test .lr-row:last-child > button:first-child';
  await page.click(back);
  await page.type('.lr-test textarea', '<Picture 1>');
  assert.ok(await page.$eval(action, el => el.hasAttribute('disabled')));
  await page.focus('.lr-test textarea');
  for (const _ of '<Picture 1>') await page.keyboard.press('Backspace');
  await upload('female', 'sky.png');
  await page.click('.lr-test [data-role=female]');
  await upload('female', 'blue.png');
  await page.click('.lr-test .lr-card:nth-child(2) button');
  await page.waitForSelector('.lr-test img', { hidden: true });
  assert.ok(!(await page.$eval('.lr-test textarea', el => el.value)).includes('@[female]'));
  await upload('female', 'blue.png');
  await page.focus('.lr-test textarea');
  await page.keyboard.press('End');
  await page.click('.lr-test [data-role=female]');
  await page.click(action);
  await page.waitForFunction(() => document.querySelector('.lr-test pre')?.textContent?.includes('guides character identity'));
  assert.match(await page.$eval('.lr-test pre', el => el.textContent), /<Picture 1>/);
  await page.click(back);
  await page.setViewport({ width: 990, height: 980 });
  await upload('male', 'sky.png');
  await page.focus('.lr-test textarea');
  await page.keyboard.press('End');
  await page.click('.lr-test [data-role=male]');
  await page.type('.lr-test textarea', ' meet');
  const initial = await page.$eval('.lr-test textarea', el => el.value);
  assert.equal(sent.length, 0);
  await page.click('[data-testid=suggest-shot]');
  await page.waitForSelector('.lr-test [role=alert]');
  assert.match(await page.$eval('.lr-test [role=alert]', el => el.textContent), /指定模型不可用/);
  assert.equal(sent.length, 0);
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'unavailable.png') });
  const picker = '[data-testid=shot-model]';
  assert.match(await page.$eval(picker, el => el.textContent), /google\/gemini-3\.5-flash$/);
  await page.click(picker);
  await page.waitForSelector('.lr-test select');
  await page.type('.lr-test input[type=search]', 'SKY');
  await page.select('.lr-test select', model);
  assert.equal(sent.length, 0);
  assert.ok((await page.$eval(picker, el => el.textContent)).includes(model));
  for (const [i, code] of ['401', '403', '402'].entries()) {
    await page.click('[data-testid=suggest-shot]');
    await page.waitForFunction(value => document.querySelector('.lr-test [role=alert]')?.textContent?.includes(value), {}, code);
    assert.doesNotMatch(await page.$eval('.lr-test', el => el.textContent), /additional approval/);
    if (code === '403') {
      await page.click('.text-diagnostics summary');
      await page.waitForSelector('.text-diagnostics pre');
      const details = await page.$eval('.text-diagnostics', el => el.textContent);
      assert.match(details, /permission_denied/);
      assert.match(details, /未经验证/);
      assert.match(details, /Access requires additional approval from your organization\./);
      assert.match(details, /响应正文JSON/);
      assert.doesNotMatch(details, /PRIVATE|fixture/);
      assert.ok(details.includes(initial.trim()));
    }
    assert.equal(checks, i);
    await page.click('[data-testid=check-shot]');
    await page.waitForFunction(value => document.querySelector('.lr-test [role=status]')?.textContent?.includes(value), {}, i ? '尚未验证' : '未识别');
    assert.equal(checks, i + 1);
    assert.equal(sent.length, i + 1);
    assert.equal(await page.$eval('.lr-test textarea', el => el.value), initial);
    if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, code + '.png') });
  }
  await page.click('[data-testid=suggest-shot]');
  await page.waitForFunction(() => document.querySelector('.lr-test [role=alert]')?.textContent?.includes('请求上限'));
  assert.equal(await page.$eval('.lr-test textarea', el => el.value), initial);
  await page.click('[data-testid=suggest-shot]');
  await page.waitForSelector('[data-testid=apply-shot]');
  assert.equal(sent.length, 5);
  assert.equal(sent[4].model, model);
  assert.equal(sent[4].messages[1].content, initial.trim());
  assert.equal(await page.$eval('.lr-test textarea', el => el.value), initial);
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'suggestion.png') });
  await page.click('.text-diagnostics summary');
  await page.waitForSelector('.text-diagnostics pre');
  await page.type('.lr-test textarea', 'x');
  assert.equal(await page.$eval('.text-diagnostics pre:last-child', el => el.textContent), initial.trim());
  assert.ok(await page.$eval('[data-testid=apply-shot]', el => el.hasAttribute('disabled')));
  await page.keyboard.press('Backspace');
  await page.click('[data-testid=apply-shot]');
  assert.match(await page.$eval('.lr-test textarea', el => el.value), /shore/);
  await page.click('[data-testid=undo-shot]');
  await page.click('.text-diagnostics summary');
  assert.equal(await page.$eval('.lr-test textarea', el => el.value), initial);
  await page.click('.lr-test input[type=checkbox]');
  const draft = () => page.$$eval('.lr-test textarea, .lr-test input[type=number], .lr-test img',
    elements => elements.map(el => el instanceof HTMLImageElement ? el.alt : (el as HTMLInputElement).value));
  const before = await draft();
  assert.equal(before.length, 5);
  companion = 'old';
  await page.click(action);
  await page.waitForFunction(() => document.querySelector('.lr-test [role=alert]')?.textContent?.includes('8199'));
  assert.deepEqual(await draft(), before);
  companion = 'ready';
  await server.providers.upsertProvider({ id: providerId, notes: 'engine=comfyui' });
  await page.click(action);
  await page.waitForFunction(() => document.querySelector('.lr-test [role=alert]')?.textContent?.includes('ref2va=companion'));
  assert.deepEqual(await draft(), before);
  assert.equal(calls.length, 0);
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'quick-test.png') });
  await server.providers.upsertProvider({ id: providerId, notes: 'engine=comfyui;ref2va=companion' });
  await page.click(action);
  await page.waitForFunction(() => document.querySelector('.lr-test pre')?.textContent?.includes('same scene'));
  const reviewed = await page.$eval('.lr-test pre', el => el.textContent);
  assert.match(reviewed, /<Picture 2><Picture 1> meet.*Cloud/);
  assert.equal(calls.length, 0);
  await page.$eval(action, el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
  await page.waitForSelector('.lr-test video');
  await page.waitForFunction(() => (document.querySelector('.lr-test video') as HTMLVideoElement)?.readyState >= 1);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.prompt, reviewed);
  assert.equal(call.model, 'local/minimax-h3-ref2va');
  assert.equal(call.referenceReview?.protocol, 'h3-companion');
  assert.equal(call.lora?.stack[0].id, file.id);
  assert.equal(call.generateAudio, false);
  assert.equal(call.duration, 3);
  assert.equal(call.resolution, '480p');
  assert.deepEqual(await Promise.all(call.referenceImages!.map(v => typeof v === 'string' ? readFile(v) : v)), [VALID_PNG_BUFFER, blue]);
  assert.deepEqual(await server.providers.getUserSettings(), settings);
  assert.deepEqual((await server.store.listProjects()).map(p => p.id), [project.id]);
  await page.click('.lr-test video + button');
  const [result] = catalog(root).files[0].results;
  assert.equal(result.render.prompt, reviewed);
  assert.match(result.quick!.prompt, /@\[female\]@\[male\] meet/);
  assert.equal(result.quick!.insert, true);
  assert.equal(await page.$eval('textarea[name=notes]', el => el.value), 'draft');
  await page.click('article video + small + button');
  await page.click('article form .lr-row button:nth-of-type(2)');
  await page.click('article button[type=submit]');
  await t.waitFor(() => assert.equal(catalog(root).files[0].personal?.cover, result.take));
  await page.reload({ waitUntil: 'networkidle2' });
  await page.click('.lr-history summary');
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'history.png') });
  assert.equal(await page.$eval('.lr-history pre', el => el.textContent), reviewed);
  await page.click('[data-testid=reuse-prompt]');
  await page.waitForSelector('.lr-test img[alt="blue.png"]');
  assert.deepEqual(await page.$$eval('.lr-test img', imgs => imgs.map(img => img.alt)), ['sky.png', 'blue.png']);
  assert.equal(await page.$eval('.lr-test textarea', el => el.value), result.quick!.prompt);
  await page.click(action);
  await page.waitForFunction(text => document.querySelector('.lr-test pre')?.textContent === text, {}, reviewed);
  await page.click(back);
  await page.keyboard.press('Escape');
  const other = { ...file, id: 'd'.repeat(64), path: '1/2/sky2.safetensors' };
  recordInstall(root, 'test/disk', other, 'sky2.safetensors');
  await page.reload({ waitUntil: 'networkidle2' });
  await page.select('article select', other.id);
  await page.click(open);
  await page.waitForSelector('.lr-test img[alt="blue.png"]');
  assert.ok((await page.$eval(picker, el => el.textContent)).includes(model));
  assert.match(await page.$eval('.lr-test', el => el.textContent), /sky2.safetensors/);
  assert.deepEqual(await page.$$eval('.lr-test img', imgs => imgs.map(img => img.alt)), ['sky.png', 'blue.png']);
  await page.click('.lr-test .lr-card:nth-child(2) button');
  await page.waitForSelector('.lr-test img[alt="blue.png"]', { hidden: true });
  await upload('male', 'blue.png');
  await page.keyboard.press('Escape');
  await page.reload({ waitUntil: 'networkidle2' });
  await page.click(open);
  await page.waitForSelector('.lr-test img[alt="blue.png"]');
  assert.equal(await page.$$('.lr-test img').then(list => list.length), 1);
  assert.deepEqual(await Promise.all(call.referenceImages!.map(v => typeof v === 'string' ? readFile(v) : v)), [VALID_PNG_BUFFER, blue]);
  assert.equal(calls.length, 1);
  await page.keyboard.press('Escape');
  await page.focus('textarea[name=notes]');
  await page.keyboard.press('End');
  await page.keyboard.type(' edited');
  const remove = '[data-testid=remove-result]';
  page.once('dialog', dialog => dialog.dismiss());
  await page.click(remove);
  assert.equal(catalog(root).files[0].results.length, 1);
  page.once('dialog', dialog => dialog.accept());
  await page.click(remove);
  await page.waitForSelector(remove, { hidden: true });
  assert.equal(await page.$eval('textarea[name=notes]', el => el.value), 'draft edited');
  await page.click('article button[type=submit]');
  await t.waitFor(() => assert.equal(catalog(root).files[0].personal?.notes, 'draft edited'));
  await page.reload({ waitUntil: 'networkidle2' });
  assert.equal(await page.$(remove), null);
  assert.equal(catalog(root).files[0].personal?.cover, undefined);
  assert.equal(catalog(root).files[0].personal?.grade, 'good');
  assert.equal(sent.length, 5);
  assert.ok(existsSync(await server.store.resolveAssetAbsolutePath(result.project, result.asset.relativePath)));
  assert.deepEqual(errors, []);
});

test('homepage director center persists settings and quick tests display the exact system used', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Chrome and web build');
  const scenario = await setupH3(t);
  const { root, fixture, server, providerId } = scenario;
  await writeFile(join(root, 'lora-runpod.json'), JSON.stringify({
    pod: 'test', volume: 'disk', login: 'test-user', identity: join(root, 'key'), projectsRoot: root,
  }));
  await server.providers.upsertProvider({ id: providerId, baseUrl: 'https://test-8188.proxy.runpod.net' });
  await server.providers.updateUserSettings({ preferRunPodH3: false });
  const { url } = await server.listen(0, '127.0.0.1');
  assert.equal((await fetch(url + '/api/director-center')).status, 401);
  const browser = await fixture.launchBrowser({ executablePath, pipe: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.setViewport({ width: 1250, height: 850 });
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (new URL(request.url()).origin !== url) return request.abort();
    return request.continue({ headers: { ...request.headers(), 'X-OpenTV-Token': server.apiToken! } });
  });
  const model = 'google/gemini-3.5-flash';
  const calls: unknown[] = [];
  t.mock.method(server.providers, 'getAgentProviderApiKey', async () => 'fixture');
  t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: model, name: 'Flash',
      supported_parameters: ['max_tokens', 'response_format'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
    assert.equal(String(target), 'https://openrouter.ai/api/v1/chat/completions');
    const body = JSON.parse(String(init.body));
    calls.push(body.messages);
    const content = body.response_format ? JSON.stringify({ shots: [{ scene: 'Lake', durationSec: 3 }] }) : 'Quiet lake.';
    return Response.json({ model, choices: [{ finish_reason: 'stop', message: { content } }] });
  });
  const click = async (name: string) => {
    const selector = '[data-testid="' + name + '"]';
    await page.waitForSelector(selector);
    await page.click(selector);
  };
  const read = () => page.$eval('#director-input', el => (el as HTMLTextAreaElement).value);
  const save = async () => {
    const result = page.waitForResponse(r => r.url().endsWith('/director-center') && r.request().method() === 'POST');
    await click('director-save');
    assert.equal((await result).status(), 200);
    await page.waitForSelector('.dc-actions [role=status]');
    assert.equal(await page.$('[data-testid=director-undo]'), null);
  };
  await page.goto(url + '/?lang=zh-CN', { waitUntil: 'networkidle2' });
  await click('nav-director-center');
  await page.waitForSelector('#director-input');
  const original = await read();
  assert.match(original, /Act as a cinematographer/);
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'director.png') });
  await checkDirectorTools(page, click, calls);
  const composed = await composeDirectorShot(page, original, click);
  assert.equal(calls.length, 0);
  await page.evaluate(async () => {
    const response = await fetch('/api/loras/draft/suggest', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'Lake' }),
    });
    if (!response.ok) throw new Error(String(response.status));
  });
  assert.deepEqual(calls.pop(), [{ role: 'system', content: original }, { role: 'user', content: 'Lake' }]);
  await click('profile-sensitive');
  await page.click('.dc-notes summary');
  await page.click('.dc-note button');
  const sensitive = await read();
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'camera.png') });
  assert.ok(sensitive.includes('\n'));
  await click('profile-general');
  assert.ok(!(await read()).includes('\n'));
  await click('profile-shot');
  assert.equal(await read(), composed);
  await save();
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('#director-input');
  assert.equal(await read(), composed);
  await click('profile-sensitive');
  assert.equal(await read(), sensitive);
  assert.equal(calls.length, 0);
  await click('nav-loras');
  await page.waitForSelector('textarea[name=example]');
  await page.type('textarea[name=example]', 'Lake');
  await click('quick-test');
  await page.waitForSelector('.lr-test fieldset:enabled');
  await click('suggest-shot');
  await page.waitForSelector('.lr-suggestion');
  assert.deepEqual(calls, [[{ role: 'system', content: composed }, { role: 'user', content: 'Lake' }]]);
  await page.click('.text-diagnostics summary');
  await page.waitForSelector('.text-diagnostics pre');
  assert.ok(await page.$eval('.text-diagnostics', el => el.textContent.includes('Hold.')));
  await page.click('.lr-test header button');
  await click('nav-director-center');
  await page.waitForSelector('#director-input');
  await click('director-reset');
  assert.equal(await read(), original);
  await save();
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('#director-input');
  assert.equal(await read(), original);
  await page.goto(url + '/?lang=en-US', { waitUntil: 'networkidle2' });
  await click('nav-director-center');
  await click('library-style');
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  assert.equal(await page.$eval('[data-testid=library-apply]', el => el.textContent.trim()), 'Append to draft');
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'styles-en.png') });
  await page.setViewport({ width: 390, height: 840 });
  await click('library-action');
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'narrow.png') });
  assert.ok(await page.$eval('.dc-page', el => el.scrollWidth <= el.clientWidth + 1));
  await checkDirectorConflict(page, click);
  await click('center-h3');
  await page.waitForSelector('#summary');
  assert.ok(await page.$eval('.dc-page', el => el.scrollWidth <= el.clientWidth + 1));
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'h3-en-narrow.png') });
  await checkStoryboardVideo(t, page, url, scenario);
});

test('changed H3 pod keeps download visible with a connection check', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Chrome and web build');
  const { root, fixture, server, providerId } = await setupH3(t);
  await writeFile(join(root, 'lora-runpod.json'), JSON.stringify({
    pod: 'old', volume: 'disk', login: 'old-user', identity: join(root, 'key'), projectsRoot: root,
  }));
  await server.providers.upsertProvider({ id: providerId, baseUrl: 'https://test-8188.proxy.runpod.net' });
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, pipe: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1250, height: 900 });
  await page.setRequestInterception(true);
  let ready = false;
  let attempts = 0;
  let offline = false;
  const install = '[data-testid=lora-install]';
  assert.equal((await fetch(url + '/api/loras/connection', { method: 'POST' })).status, 401);
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.origin !== url) return request.abort();
    const reply = (data: unknown, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (target.pathname === '/api/loras/ref2va') return reply({ status: 'originMismatch' });
    if (target.pathname === '/api/loras/connection') {
      const body = JSON.parse(request.postData()!);
      if (body.login === 'test-user') return reply({ checked: true, ticket: 'proof' });
      if (body.ticket === 'proof') ready = true;
      return reply(ready ? { checked: true } : { error: 'login' });
    }
    if (ready && target.pathname.startsWith('/api/loras')) {
      if (target.pathname.endsWith('/install')) {
        attempts++;
        if (attempts === 1) {
          offline = true;
          return reply({}, 400);
        }
      }
      if (offline) return reply({}, 503);
      const data = catalog(root, 'test/disk');
      if (attempts === 1) data.files[1].progress = { phase: 'failed', at: 'checking' };
      if (attempts === 2) data.files[1].installed = 'sky2.safetensors';
      return reply({ ...data, podReady: true });
    }
    return request.continue({ headers: { ...request.headers(), 'X-OpenTV-Token': server.apiToken! } });
  });
  await page.goto(url + '/loras?lang=zh-CN', { waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-testid=quick-test]');
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'mismatch.png') });
  const actions = await page.$$eval('article button:disabled', buttons => buttons.map(b => b.textContent.trim()));
  assert.ok(actions.includes('下载到 RunPod 并校验'), 'Pod mismatch hid the disabled download action');
  assert.match(await page.$eval('article', el => el.textContent), /检查连接/);
  await page.setViewport({ width: 390, height: 844 });
  await page.goto(url + '/loras?lang=en-US', { waitUntil: 'networkidle2' });
  await page.waitForSelector('.lr-pod input');
  await page.type('.lr-pod input', 'test-user');
  await page.click('.lr-pod button');
  await page.waitForFunction(() => document.querySelector('.lr-pod button')?.textContent === 'Save binding');
  assert.match(await page.$eval('.lr-pod', el => el.textContent), /Ref2VA address mismatch/);
  assert.ok(await page.$(install + ':disabled'));
  assert.ok(await page.$eval('article', el => el.scrollWidth <= el.clientWidth + 1));
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'binding-en.png') });
  await page.click('.lr-pod button');
  await page.waitForSelector(install + ':enabled');
  const ids = await page.$$eval('article select:first-child option', options => options.map(o => o.value));
  await page.select('article select', ids[1]);
  await page.type('textarea[name=notes]', 'keep me');
  await page.$eval(install, el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
  await page.waitForSelector('[data-testid=lora-refresh]');
  assert.equal(attempts, 1);
  offline = false;
  await page.click('[data-testid=lora-refresh]');
  await page.waitForSelector('article .lr-failure');
  await page.waitForSelector(install + ':enabled');
  assert.equal(await page.$eval('textarea[name=notes]', el => el.value), 'keep me');
  await page.select('article select', ids[0]);
  await page.waitForSelector('article .lr-installed');
  await page.select('article select', ids[1]);
  assert.match(await page.$eval(install, el => el.textContent), /Retry/);
  await page.$eval(install, el => el.scrollIntoView({ block: 'center' }));
  if (browserTestConfig.screenshots) await page.screenshot({ path: join(browserTestConfig.screenshots, 'retry-en.png') });
  await page.click(install);
  await page.waitForSelector('article .lr-installed');
  assert.equal(attempts, 2);
  assert.ok(await page.$('[data-testid=quick-test]:enabled'));
});
