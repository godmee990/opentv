import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { answerAppConfirmation } from './helpers/app-confirmation.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('signed-out adult director builds and edits a sequence in both languages', async t => {
  const { executablePath } = browserTestConfig;
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg || !executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Edge or Chrome, web/dist and FFmpeg');
  const home = mkdtempSync(join(tmpdir(), 'canvas-browser-'));
  const dir = join(home, 'studio');
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: dir, PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0', FFMPEG_PATH: ffmpeg });
  settingsStore(dir).update({ openrouter: { apiKey: 'fixture', sensitiveModel: 'fixture-director' } });
  const { loras, upsert, assets } = labStore(dir);
  const row = upsert({ fileName: 'sky.safetensors', rating: 'excellent' });
  loras.save(row.id, { ...row, installStatus: 'installed' });
  writeFileSync(join(dir, 'sample.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  assets.save('prop', { id: 'prop', slotRole: 'prop', label: 'Suitcase', fileName: 'sample.png', storagePath: 'sample.png',
    enabledByDefault: true, sortOrder: 0, mediaKind: 'image', mimeType: 'image/png', byteSize: 68, createdAt: '' });
  const other = upsert({ fileName: 'moon.safetensors', rating: 'good' });
  loras.save(other.id, { ...other, installStatus: 'installed' });
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith('/chat/completions')) return Response.json({ data: [] });
    requests++;
    const prompt = ['subject_definitions','summary','retention_analysis','detailed_description','overall_soundscape','non_diegetic_music']
      .map(k => k + ': Walk <Picture 1>').join('\n');
    const result = String(init?.body).includes('catalog') ? { storyBible: {}, shots: ['setup', 'warmup'].map(phase =>
      ({ title: phase, phase, durationSec: 5, loraId: row.id, shotScript: 'Walk' })) }
      : { ref2vaPromptEn: prompt, ref2vaPromptZh: prompt };
    return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
  });
  const server = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(server);
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, director, add, plan, batch, labels, options] of [
    ['en-US', 'Adult Director', '+ Add asset', 'Build Workflow', 'Generate 6-section prompts for all shots',
      ['LoRA Pool', 'Output Quality'], [
        'Portrait Fast · 352×640', 'Portrait Standard · 480×832', 'Portrait HD · 736×1280',
      ]],
    ['zh-CN', '成人导演', '+ 添加素材', '拆解分镜工作流', '批量生成全镜 6 段提示词',
      ['LoRA 选材', '出品质量'], [
        '竖屏极速 · 352×640', '竖屏标准 · 480×832', '竖屏高清 · 736×1280',
      ]],
  ] as const) {
    await server.providers.updateUserSettings({ locale });
    const { project, canvas } = await server.store.createProject({ name: locale, aspectRatio: '9:16' });
    const asset = await server.store.saveAssetBuffer(project.id, { filename: 'actor.png', kind: 'image',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
    await server.store.addNode(project.id, canvas.id, { type: 'image', position: { x: 20, y: 40 },
      data: { label: 'Anime cast', status: 'completed', outputAssets: [asset] } });
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    await page.setViewport({ width: 1360, height: 940 });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const click = async (label: string) => {
      await page.waitForFunction(text => [...document.querySelectorAll('button,[role=tab]')].some(el => el.textContent?.trim() === text), {}, label);
      await page.evaluate(text => [...document.querySelectorAll<HTMLElement>('button,[role=tab]')].find(el => el.textContent?.trim() === text)?.click(), label);
    };
    try {
      await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id, { waitUntil: 'networkidle2' });
      await page.waitForSelector('.react-flow__pane');
      await page.mouse.click(185, 220, { button: 'right' });
      await click(director);
      const selector = '.react-flow__node-director';
      await page.waitForSelector(selector);
      await page.$eval(selector, el => (el as HTMLElement).click());
      const field = selector + ' textarea';
      await page.type(field, 'Walk');
      const point = await page.$eval(field, element => {
        const el = element as HTMLTextAreaElement;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.font = style.fontSize + ' ' + style.fontFamily;
        return { x: rect.x + (el.clientLeft + parseFloat(style.paddingLeft) + ctx.measureText('Wa').width) * rect.width / el.offsetWidth,
          y: rect.y + 18 * rect.height / el.offsetHeight };
      });
      await page.mouse.click(point.x, point.y);
      const selection = () => page.$eval(field, element => {
        const el = element as HTMLTextAreaElement;
        return [el.value, el.selectionStart, el.selectionEnd, document.activeElement === el];
      });
      assert.deepEqual(await selection(), ['Walk', 2, 2, true]);
      await page.keyboard.type('X');
      assert.deepEqual(await selection(), ['WaXlk', 3, 3, true]);
      await page.keyboard.press('Backspace');
      const session = await page.createCDPSession();
      for (const text of ['z', 'zhong']) {
        await session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      }
      assert.deepEqual(await selection(), ['Wazhonglk', 7, 7, true]);
      await session.send('Input.insertText', { text: '中' });
      assert.deepEqual(await selection(), ['Wa中lk', 3, 3, true]);
      await session.detach();
      const controls = await page.$$eval('.otv-h3-row label select', selects => selects.map(select => ({
        label: select.labels?.[0].firstChild?.textContent,
        value: select.value,
        options: Array.from(select.options, option => option.text),
      })));
      assert.deepEqual(controls.map(control => control.label), labels);
      assert.deepEqual(controls[1].options, options);
      assert.doesNotMatch(await page.$eval('.otv-h3', el => el.textContent), /[?\uFFFD]/);
      assert.equal(controls[1].value, 'portrait_fast');
      await page.waitForSelector('.otv-h3 small[role=status]');
      await click(add);
      await click('Anime cast');
      await page.waitForSelector('.otv-h3 small[role=status]', { hidden: true });
      await click(add);
      await click('Suitcase');
      await page.waitForSelector('.otv-h3-strip img');
      await click(plan);
      assert.match(await answerAppConfirmation(page, 'confirm'), /OpenRouter/);
      await page.waitForSelector('.otv-shot-mini');
      const graph = await server.store.getCanvas(project.id, canvas.id);
      assert.deepEqual(graph.nodes.map(n => n.type).sort(), ['director', 'editor', 'image', 'script', 'video', 'video']);
      assert.equal(graph.nodes.find(n => n.type === 'director')?.data.prompt, 'Wa中lk');
      for (const video of graph.nodes.filter(n => n.type === 'video')) {
        assert.equal(video.data.adultVideo?.qualityPreset, 'portrait_fast');
        assert.deepEqual(video.data.adultVideo?.references.map(r => [r.role, r.refId]), [['character', asset.relativePath], ['prop', 'prop']]);
      }
      await page.$$eval('.otv-shot-mini', els => (els[1] as HTMLElement).click());
      await page.waitForSelector('select[name=lora] option[value="' + other.id + '"]');
      await page.select('select[name=lora]', other.id);
      await page.select('select[name=continuity]', 'prev_last_frame_first');
      await page.$eval('.otv-shot-dialog button[type=submit]', el => (el as HTMLElement).click());
      await click(batch);
      assert.match(await answerAppConfirmation(page, 'confirm'), /OpenRouter/);
      await page.waitForFunction(() => [...document.querySelectorAll('.react-flow__node-script button')].some(el => el.textContent?.endsWith('#2')));
      await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.react-flow__node-script button')].find(el => el.textContent?.endsWith('#2'))?.click());
      await page.waitForSelector('.v2-detail[open] pre');
      assert.equal(await page.$eval('.otv-bar-run-btn', button => (button as HTMLButtonElement).disabled), false);
      const saved = await server.store.getCanvas(project.id, canvas.id);
      const second = saved.nodes.filter(n => n.type === 'video')[1].data.adultVideo!;
      assert.equal(second.loraId, other.id);
      assert.equal(second.continuityMode, 'prev_last_frame_first');
      assert.ok(second.expandTraceId);
      assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /�|锟斤拷/);
      assert.deepEqual(errors, []);
    } catch (error) {
      t.diagnostic(JSON.stringify({ errors, requests, text: await page.evaluate(() => document.body.innerText.slice(-900)) }));
      throw error;
    } finally {
      await page.close();
    }
  }
  assert.equal(requests, 6);
});
