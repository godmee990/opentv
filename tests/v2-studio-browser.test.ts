import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { saveCard } from '../server/v2/card-store.ts';
import { directorStore } from '../server/v2/director-store.ts';
import { actionStore } from '../server/v2/action-store.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { checkQualityOptions } from './helpers/v2-quality.ts';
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
  lab.upsert({ fileName: 'NF-22-L-e8.safetensors' });
  lab.upsert({ fileName: 'minimax_h3_open_regenerate.safetensors' });
  const pending = lab.upsert({ fileName: 'pending.safetensors' });
  lab.loras.save(pending.id, { ...pending, installStatus: 'installed' });
  saveCard(dir, item.id, { summaryZh: 'A', summaryEn: 'Pivot', cameraAnglesZh: [], cameraAnglesEn: ['high angle'],
    pacingBeatsZh: [], pacingBeatsEn: [], actionVocabZh: [], actionVocabEn: [], soundCuesEn: [], pitfallsZh: [],
    pitfallsEn: [], recommendedStrength: 0.7 }, 'sample', false);
  writeFileSync(join(dir, 'pose.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  actionStore(dir).run(db => db.exec(`INSERT INTO v2_action_poses(pose_id,system_zh,pose_code,category_zh,category_en,name_zh,name_en)
    VALUES ('p','a','b','c','d','Turn','Turn'), ('q','a','b','c','d','Jump','Jump');
    INSERT INTO v2_action_pose_images(image_id,pose_id,local_thumb_path,local_orig_path,download_status)
    VALUES ('angle','q','pose.png','pose.png','downloaded')`));
  actionStore(dir).run(db => {
    db.prepare(`INSERT INTO v2_action_lora_bindings(pose_id,lora_id,match_source,match_score,matched_terms_json,
      fit_reason_zh,fit_reason_en,angle_note_zh,angle_note_en,rerank_trace_id)
      VALUES('p',?,'semantic_auto',91,'[]','Turn ZH','Turn EN','Profile ZH','Profile EN','sample')`).run(item.id);
    db.prepare(`INSERT INTO v2_action_lora_bindings(pose_id,lora_id,match_source,match_score,matched_terms_json)
      VALUES('p',?,'semantic_auto',80,'[]')`).run(pending.id);
    db.prepare('INSERT INTO calls VALUES(?,?)').run('sample', JSON.stringify({
      traceId: 'sample', entryPoint: 'action_kb.lora_rerank', status: 'ok', model: 'fixture',
    }));
  });
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, width, label] of [['en-US', 1440, 'Fast Test'], ['zh-CN', 900, '\u6781\u901f\u6d4b\u8bd5']] as const) {
    const session = directorStore(dir).create({ title: 'Demo', model: null, params: {} }, []);
    actionStore(dir).run(db => db.prepare(`INSERT INTO v2_director_messages
      (message_id,session_id,role,content,recommendations_json,created_at) VALUES(?,?,'assistant','Demo',?,?)`)
      .run(locale, session, JSON.stringify([{ poseId: 'p', reason: 'Turn', suggestedLoras: [item.id] }]), new Date().toISOString()));
    await server.providers.updateUserSettings({ locale });
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.setViewport({ width, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    let status = 'not_installed';
    let reads = 0;
    const requests: string[] = [];
    const submitted: string[] = [];
    await page.setRequestInterception(true);
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      requests.push(path);
      if (req.method() === 'POST' && /\/(rerank-loras|extract-cards|enrich)$/.test(path)) {
        submitted.push(path);
        return req.respond({ contentType: 'application/json', body: JSON.stringify({ status: 'completed', running: null }) });
      }
      if (path.endsWith('/v2/loras')) reads++;
      if (path.endsWith('/install')) status = 'downloading';
      if (path.endsWith('/install-status') || path.endsWith('/install')) {
        return req.respond({ contentType: 'application/json', body: JSON.stringify({
          status, percent: 42, bytesDownloaded: 42000000, totalBytes: 100000000, fileName: item.fileName,
        }) });
      }
      return req.continue();
    });
    const checkCopy = async () => {
      const text = await page.$eval('.v2-studio', el => el.textContent);
      assert.doesNotMatch(text, /\?{2}|\uFFFD|\s\?\s/);
    };
    const click = async (selector: string) => {
      await page.waitForSelector(selector, { visible: true });
      await page.click(selector);
    };
    const confirmBatch = async (kind: string, path: string, count: number) => {
      await page.waitForNetworkIdle({ concurrency: 2 });
      const selector = '[data-batch=' + kind + ']';
      const modal = 'dialog.v2-batch[open]';
      const before = requests.length;
      await click(selector);
      const warning = await page.$eval(modal + ' p', el => el.textContent);
      assert.ok(warning.includes('google/gemini-3.5-flash') && warning.includes(String(count)), warning);
      await click(modal + ' button:first-child');
      await page.waitForSelector(modal, { hidden: true });
      await click(selector);
      await page.keyboard.press('Escape');
      await page.waitForSelector(modal, { hidden: true });
      assert.deepEqual(requests.slice(before), []);
      await click(selector);
      const sent = page.waitForRequest(req => req.url().endsWith(path) && req.method() === 'POST');
      await click(modal + ' [data-confirm]');
      await sent;
      assert.deepEqual(submitted.splice(0), ['/api/v2/' + path]);
    };
    const output = async () => {
      await page.waitForSelector('select[name=qualityPreset]', { visible: true });
      await checkQualityOptions(page, 'select[name=qualityPreset]', locale);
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
      await page.waitForSelector('input[aria-label="Civitai API Key"][type=password]');
      await checkCopy();
      await click('.v2-studio > .v2-actions button:nth-child(2)');
      await page.waitForNetworkIdle();
      await checkCopy();
      await click('.v2-studio > .v2-actions button:nth-child(3)');
    };
    const title = (name: string) => page.waitForFunction(value =>
      document.querySelector('[data-director=session][aria-pressed=true]')?.textContent?.includes(value), {}, name);
    await open();
    await page.waitForSelector('[data-director=new]');
    const summary = '.rated-bindings summary';
    await page.waitForSelector(summary, { visible: true });
    assert.match(await page.$eval(summary, el => el.textContent), /\[S\].*S\/A · 1.*Ref2VA · 1.*1 /);
    await click(summary);
    const rows = await page.$eval('.rated-bindings', el => el.textContent);
    assert.match(rows, /\[S\] Ref2VA.*91\/100/);
    assert.match(rows, /\[C\] H3.*80\/100/);
    await page.waitForSelector('.rated-bindings div .v2-pass', { visible: true });
    await checkCopy();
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
    await page.waitForSelector('input[name=useLoraCard]:checked');
    await click('.rated-pipeline .v2-card summary');
    assert.match(await page.$eval('.rated-pipeline .v2-card', el => el.textContent), /high angle/);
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
    await checkCopy();
    await click('[data-director=flow]');
    await page.waitForSelector('.v2-graph');
    await checkCopy();
    await click('.v2-studio > .v2-actions button:nth-child(4)');
    await page.waitForSelector('.lab-excluded:not([open])');
    const excludedSummary = await page.$eval('.lab-excluded summary', el => el.textContent);
    assert.match(excludedSummary, label === 'Fast Test' ? /System Turbo 1 · Incompatible 1/ : /系统加速 1 · 不兼容 1/);
    await click('.lab-excluded summary');
    assert.equal((await page.$$('.lab-excluded div')).length, 2);
    assert.equal((await page.$$('.lab-list button')).length, 2);
    await click('.lab-excluded summary');
    await confirmBatch('cards', 'loras/extract-cards', 1);
    await page.waitForSelector('dialog.v2-batch', { hidden: true });
    await page.locator('.lab-list button[title="fixture_ref2va.safetensors"]').click();
    await page.waitForSelector('[data-card-trace]');
    const override = 'select[name=pipelineFitOverride]';
    await page.waitForSelector(override);
    await page.select(override, 'fl2v_i2v');
    await page.waitForFunction(() => document.querySelector('.lab-quality strong')?.textContent?.includes('FL2VA'));
    await page.waitForSelector(override + ':enabled');
    await page.select(override, '');
    await page.waitForFunction(() => document.querySelector('.lab-quality strong')?.textContent?.includes('Ref2VA'));
    await click('.lab-panel .v2-card summary');
    await page.waitForSelector('textarea[name=cameraAnglesEn]', { visible: true });
    await click('[data-card-trace]');
    await page.waitForFunction(() => document.querySelector('dialog.v2-detail[open] h2')?.textContent?.includes('action_kb.lora_rerank'));
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.v2-detail', { hidden: true });
    await output();
    await page.select('select[name=tier]', 'S');
    await page.select('select[name=fit]', 'ref2va');
    assert.match(await page.$eval('.lab-list b', el => el.textContent), /\[S\] Ref2VA/);
    await checkCopy();
    await click('[data-kb]');
    await page.waitForSelector('.kb-binding');
    await confirmBatch('rerank', 'actions/rerank-loras', 2);
    await confirmBatch('enrich', 'actions/enrich', 2);
    assert.match(await page.$eval('.kb-binding', el => el.textContent), locale === 'en-US' ? /Profile EN/ : /Profile ZH/);
    await click('.action-kb > .v2-actions button:nth-child(5)');
    await page.waitForFunction(() => document.querySelector('.action-kb > .kb-select')?.textContent?.includes('Jump'));
    await click('.kb-binding button');
    await page.waitForFunction(() => document.querySelector('dialog.v2-detail[open] h2')?.textContent?.includes('action_kb.lora_rerank'));
    await checkCopy();
    await page.goto(url + '/assets');
    const tab = (index: number) => '[data-testid=assets-view] [role=tab]:nth-of-type(' + index + ')';
    await page.waitForFunction(() => document.querySelectorAll('[data-testid=assets-view] .otv-pill-count')[6]?.textContent === '2');
    assert.equal(await page.$$eval('[data-testid=assets-view] [role=tab]', rows => rows.length), 7);
    await click(tab(6));
    await page.waitForSelector('.lab-excluded');
    assert.equal(new URL(page.url()).search, '?tab=loras');
    await page.reload();
    await page.waitForSelector('[data-eval-tab]');
    await click('.lab-list button[title="fixture_ref2va.safetensors"]');
    await click('[data-card-trace]');
    await page.waitForSelector('dialog.v2-detail[open]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.v2-detail', { hidden: true });
    await checkCopy();
    await click(tab(7));
    await page.waitForSelector('.kb-binding');
    assert.equal(new URL(page.url()).search, '?tab=actions');
    await page.reload();
    await click('.kb-binding button');
    await page.waitForSelector('dialog.v2-detail[open]');
    await page.mouse.click(5, 5);
    await page.waitForSelector('dialog.v2-detail', { hidden: true });
    await checkCopy();
    await click('[data-pose=q]');
    await click('.kb-angles button:last-child');
    await page.waitForSelector('.lab-assets img');
    assert.equal(new URL(page.url()).search, '?tab=loras');
    await click(tab(2));
    await page.waitForSelector('.otv-reference-grid img');
    assert.equal(new URL(page.url()).search, '?tab=image');
    const upload = await page.waitForSelector('.otv-references input[type=file]');
    assert.ok(upload);
    await upload.uploadFile(join(dir, 'pose.png'));
    await page.waitForFunction(() => document.querySelectorAll('.otv-reference-grid form').length === 2);
    const card = '.otv-reference-grid form:first-child ';
    await page.select(card + 'select', 'scene');
    await page.type(card + 'input[name=notes]', 'interior');
    await click(card + 'button[type=submit]');
    await page.waitForSelector(card + 'button:enabled');
    assert.ok(lab.assets.list().some(row => row.notes === 'interior' && row.slotRole === 'scene'));
    page.once('dialog', dialog => void dialog.accept());
    await click(card + 'button[type=button]');
    await page.waitForFunction(() => document.querySelectorAll('.otv-reference-grid form').length === 1);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
