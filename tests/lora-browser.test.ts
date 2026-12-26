import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { resolveChromeBinary } from './helpers/browser.ts';
import { catalog, recordInstall, syncFiles } from '../server/lora-library.ts';
import { readCard } from '../server/lora-source.ts';
import { VALID_MP4_BUFFER, VALID_PNG_BUFFER } from './fixtures/media.ts';

test('desktop library persists ratings and the video picker dispatches only after approval', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Chrome and web build');
  const root = await mkdtemp(join(tmpdir(), 'lora-ui-'));
  const fixture = manageOpenDesignFixture(t, root);
  fixture.setEnvironment({ HOME: root, USERPROFILE: root, TMP: root, TEMP: root, OPENTV_HOME: root,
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
  await server.store.addNode(project.id, canvas.id, { type: 'video', id: 'sky', position: { x: 0, y: 0 },
    data: { label: 'Sky', model: 'local/minimax-h3-ref2va', providerId, mode: 'reference-to-video', durationSec: 3,
      resolution: '480p', videoTreatment: 'normal', prompt: 'Lake', inputAssets: [{ ...image, role: 'reference' }] } });
  const seeds: number[] = [];
  t.mock.method(server.providers, 'generateVideo', async (input: { model: string; extraParams: { seed: number } }) => {
    seeds.push(input.extraParams.seed);
    return { modelId: input.model, providerId, outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
  });
  const { url } = await server.listen(0, '127.0.0.1');
  assert.equal((await fetch(url + '/api/loras')).status, 401);
  const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.setViewport({ width: 1440, height: 900 });
  await page.setRequestInterception(true);
  let picker = false;
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.origin !== url) return request.abort();
    if (target.pathname === '/api/agents') return request.respond({ contentType: 'application/json', body: '{"agents":[]}' });
    if (picker && target.pathname === '/api/loras') return request.respond({ contentType: 'application/json',
      body: JSON.stringify({ ...catalog(root, 'test/disk'), podReady: true }) });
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
    picker = true;
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id + '?lang=zh-CN', { waitUntil: 'networkidle2' });
    await page.$eval('.react-flow__node[data-id="sky"]', el => (el as HTMLElement).click());
    await page.waitForSelector('[data-testid=lora-picker]');
    await page.click('[data-testid=lora-picker]');
    await page.waitForSelector('dialog.lora select option[value="' + file.id + '"]');
    await page.select('dialog.lora select', file.id);
    await page.waitForSelector('.lr-card');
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
  } catch (error) {
    console.error(await page.evaluate(() => document.body.innerText.slice(-800)));
    throw error;
  }
});
