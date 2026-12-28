import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { actionsEn, actionsZh } from '../web/src/i18n/actions.ts';
import gallery from '../server/v2/action-gallery.json' with { type: 'json' };
import { actionStore } from '../server/v2/action-store.ts';
import { crawl } from '../server/v2/action-gallery.ts';
import { enrich } from '../server/v2/action-vision.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { matchLoras } from '../server/v2/action-match.ts';

async function fixtures(dir) {
  const store = actionStore(dir);
  const categories = Object.keys(gallery.categories);
  const rows = Object.keys(gallery.titles).flatMap((code, i) => ['front', 'high', 'low', 'side', 'diag'].map(angle => {
    const id = 'pair60_' + code + '_' + angle;
    return { id, 体系: gallery.system, 姿势编号: code, 分类: categories[i % categories.length], 姿势名称: code,
      角度: angle, 缩略图: 'thumbs/' + id + '.jpg', 原图: 'img/' + id + '.png' };
  }));
  const jpeg = await readFile('web/public/covers/digital-lipsync.jpg');
  const png = await readFile('web/public/icon-192.png');
  await crawl(dir, store, async url => url.endsWith('json') ? Response.json(rows)
    : new Response(url.endsWith('jpg') ? jpeg : png), { completed: 0 });
  settingsStore(dir).update({ openrouter: { apiKey: 'synthetic' } });
  const content = JSON.stringify({ englishCategory: 'Standing', englishTitle: 'Knee lift',
    professionalTerms: ['knee lift'], searchAliases: [], stagingGuidanceEn: 'Side', stagingGuidanceZh: gallery.system });
  await enrich(dir, store, async () => Response.json({ choices: [{ message: { content } }] }), {}, 'pair60_P001');
  const lora = labStore(dir).upsert({ fileName: 'knee_lift.safetensors', displayName: 'Fixture lift' });
  matchLoras(store, [lora]);
}

export async function smoke(env, live = false) {
  const home = await mkdtemp(join(tmpdir(), 'opentv-actions-'));
  let studio, browser;
  let base = 'http://127.0.0.1:4199';
  try {
    if (!live) {
      Object.assign(env, { HOME: home, USERPROFILE: home, OPENTV_HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'),
        OPENTV_PROJECTS_DIR: join(home, 'projects'), OPENTV_CONFIG_PATH: join(home, 'config.json'),
        OPENTV_V2_DATA_DIR: join(home, 'v2-state'), OPENTV_TELEMETRY: '0' });
      await fixtures(env.OPENTV_V2_DATA_DIR);
      const { createServer } = await import('../server/index.ts');
      studio = await createServer({ webDistDir: resolve('web/dist'), projectsDir: env.OPENTV_PROJECTS_DIR,
        configPath: env.OPENTV_CONFIG_PATH, templatesPath: join(home, 'templates.json'),
        enableWatcher: false, tracking: { spmA: null } });
      base = (await studio.listen(0, '127.0.0.1')).url;
    }
    browser = await puppeteer.launch({ executablePath: env.CHROME_PATH, userDataDir: join(home, 'browser'),
      headless: true, pipe: true, args: ['--disable-gpu'] });
    const poses = await (await fetch(base + '/api/v2/actions/poses')).json();
    const bound = poses.find(p => p.bindings.length);
    assert.ok(bound);
    for (const [locale, copy, width] of [['en-US', actionsEn, 1440], ['zh-CN', actionsZh, 900]]) {
      const errors = [];
      const page = await browser.newPage();
      page.setDefaultTimeout(10000);
      await page.setViewport({ width, height: 880 });
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.setRequestInterception(true);
      page.on('request', async req => {
        const url = new URL(req.url());
        if (url.origin !== base || (live && req.method() !== 'GET')) return req.respond({ status: 204 });
        if (url.pathname === '/api/settings') {
          const data = await (await fetch(url)).json();
          data.settings.locale = locale;
          return req.respond({ contentType: 'application/json', body: JSON.stringify(data) });
        }
        return req.continue();
      });
      await page.goto(base + '/settings/v2');
      await page.waitForSelector('[data-kb]');
      await page.click('[data-kb]');
      await page.waitForSelector('[data-pose]');
      assert.equal(await page.$eval('[data-kb]', e => e.textContent.trim()), copy.title);
      assert.equal(await page.$$eval('[data-category]', els => els.length), 13);
      assert.equal(await page.$$eval('[data-pose]', els => els.length), 55);
      await page.waitForFunction(() => [...document.querySelectorAll('.kb-angles img')]
        .filter(i => i.naturalWidth && i.src.includes('/actions/images/')).length === 5);
      await page.click('.kb-angles button');
      await page.waitForFunction(() => document.querySelector('.action-kb dialog img')?.naturalWidth);
      await page.click('.action-kb dialog button');
      await page.click('.action-kb article > .v2-actions button:last-child');
      await page.waitForSelector('.v2-detail[open] pre');
      assert.equal(page.url(), base + '/settings/v2');
      await page.click('.v2-detail button');
      await page.waitForSelector('.v2-detail', { hidden: true });
      await page.click('[data-pose="' + bound.poseId + '"]');
      await page.waitForSelector('.kb-binding');
      assert.ok(await page.$eval('.kb-binding', e => e.textContent.includes('/100')));
      assert.ok(await page.$eval('.action-kb', e => e.scrollWidth <= e.clientWidth + 1));
      if (!live) {
        await page.click('.kb-angles button:nth-child(2)');
        await page.waitForSelector('.lab-main [name=draft]');
        await page.waitForFunction(() => [...document.querySelectorAll('.lab-main label')]
          .some(el => el.textContent.includes('pair60_P001_front') && el.querySelector('input:checked')));
      }
      assert.deepEqual(errors, []);
      console.log(locale, live ? 'Read-only live' : 'Mock', '13 categories, 55 poses, zoom, trace and bindings passed');
      await page.close();
    }
  } finally {
    await browser?.close();
    await studio?.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
