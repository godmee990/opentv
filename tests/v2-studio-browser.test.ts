import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { actionStore } from '../server/v2/action-store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('v2 shows presets, persists action titles and resumes download progress in both languages', async t => {
  const { executablePath } = browserTestConfig;
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires CHROME_PATH and web/dist');
  const home = mkdtempSync(join(tmpdir(), 'v2-browser-'));
  const dir = join(home, 'v2');
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home, OPENTV_V2_DATA_DIR: dir,
    PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0' });
  const server = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(server);
  const { url } = await server.listen(0, '127.0.0.1');
  const lab = labStore(dir);
  const item = lab.upsert({ fileName: 'fixture_ref2va.safetensors', rating: 'excellent' });
  writeFileSync(join(dir, 'pose.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  actionStore(dir).run(db => db.exec(`INSERT INTO v2_action_poses(pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en)
    VALUES ('p','a','b','c','d','Turn','Turn'), ('q','a','b','c','d','Jump','Jump');
    INSERT INTO v2_action_pose_images(image_id,pose_id,local_thumb_path,local_orig_path,download_status)
    VALUES ('angle','q','pose.png','pose.png','downloaded')`));
  actionStore(dir).run(db => {
    db.prepare(`INSERT INTO v2_action_lora_bindings(pose_id,lora_id,match_source,match_score,matched_terms_json,
      fit_reason_zh,fit_reason_en,angle_note_zh,angle_note_en,rerank_trace_id)
      VALUES('p',?,'semantic_auto',91,'[]','Turn ZH','Turn EN','Profile ZH','Profile EN','sample')`).run(item.id);
    db.prepare('INSERT INTO calls VALUES(?,?)').run('sample', JSON.stringify({
      traceId: 'sample', entryPoint: 'action_kb.lora_rerank', status: 'ok', model: 'fixture',
    }));
  });
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, width, label] of [['en-US', 1440, 'Fast Test'], ['zh-CN', 900, '\u6781\u901f\u6d4b\u8bd5']] as const) {
    await server.providers.updateUserSettings({ locale });
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.setViewport({ width, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    let status = 'not_installed';
    let reads = 0;
    await page.setRequestInterception(true);
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path.endsWith('/v2/loras')) reads++;
      if (path.endsWith('/install')) status = 'downloading';
      if (path.endsWith('/install-status') || path.endsWith('/install')) {
        return req.respond({ contentType: 'application/json', body: JSON.stringify({
          status, percent: 42, bytesDownloaded: 42000000, totalBytes: 100000000, fileName: item.fileName,
        }) });
      }
      return req.continue();
    });
    const click = async (selector: string) => {
      await page.waitForSelector(selector, { visible: true });
      await page.click(selector);
    };
    const output = async () => {
      await page.waitForSelector('select[name=qualityPreset]', { visible: true });
      const fields = await page.evaluate(() => {
        const select = document.querySelector<HTMLSelectElement>('select[name=qualityPreset]')!;
        const duration = document.querySelector<HTMLInputElement>('input[name=durationSec]')!;
        return [select.value, select.selectedOptions[0].textContent, duration.value, duration.disabled, duration.readOnly,
          document.querySelectorAll('input[name^=width],input[name^=height]').length];
      });
      assert.deepEqual(fields, ['fast', label + ' · 640×352', '15', false, false, 0]);
    };
    const open = async () => {
      await page.goto(url + '/settings/v2');
      await output();
      await click('.v2-studio > .v2-actions button:nth-child(3)');
    };
    const title = (name: string) => page.waitForFunction(value =>
      document.querySelector('[data-director=session][aria-pressed=true]')?.textContent?.includes(value), {}, name);
    await open();
    await page.waitForSelector('[data-director=new]');
    const count = await page.$$eval('[data-director=session]', rows => rows.length);
    await click('[data-director=new]');
    await page.waitForFunction(n => document.querySelectorAll('[data-director=session]').length > n, {}, count);
    await output();
    await page.select('select[name=poseId]', 'p');
    await title('Turn');
    await page.select('select[name=qualityPreset]', 'hd');
    await page.focus('input[name=durationSec]');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type('8');
    await click('.rated-chat > .v2-actions button');
    await click('dialog[open] button:has(img)');
    await title('Jump');
    assert.match(await page.$eval('.rated-pipeline select:has(optgroup)', el => el.textContent), /\[S\] Ref2VA/);
    await page.select('.rated-pipeline select:has(optgroup)', item.id);
    await click('.rated-pipeline strong.v2-fail + button');
    await page.waitForSelector('progress[value="42"]');
    await open();
    await title('Jump');
    await page.waitForSelector('progress[value="42"]');
    assert.equal(await page.$eval('select[name=qualityPreset]', el => (el as HTMLSelectElement).value), 'hd');
    assert.equal(await page.$eval('input[name=durationSec]', el => (el as HTMLInputElement).value), '8');
    assert.match(await page.$eval('.lab-progress', el => el.textContent), /42%.*42.0 MB.*100.0 MB/);
    status = 'failed';
    await page.waitForSelector('.rated-pipeline .v2-fail');
    await click('.rated-pipeline strong.v2-fail + button');
    await page.waitForSelector('progress[value="42"]');
    const before = reads;
    status = 'installed';
    await page.waitForSelector('.rated-pipeline .v2-pass');
    assert.ok(reads > before);
    await click('.v2-studio > .v2-actions button:nth-child(4)');
    await click('.lab-list button[title]');
    await output();
    await page.select('select[name=tier]', 'S');
    await page.select('select[name=fit]', 'ref2va');
    assert.match(await page.$eval('.lab-list b', el => el.textContent), /\[S\] Ref2VA/);
    await click('[data-kb]');
    await page.waitForSelector('.kb-binding');
    assert.match(await page.$eval('.kb-binding', el => el.textContent), locale === 'en-US' ? /Profile EN/ : /Profile ZH/);
    await click('.action-kb > .v2-actions button:nth-child(5)');
    await page.waitForFunction(() => document.querySelector('.action-kb > .kb-select')?.textContent?.includes('Jump'));
    await click('.kb-binding button');
    await page.waitForFunction(() => document.querySelector('dialog.v2-detail[open] h2')?.textContent?.includes('action_kb.lora_rerank'));
    assert.deepEqual(errors, []);
    await page.close();
  }
});
