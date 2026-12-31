import { runCommand } from '../server/child-processes.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
  const config = settingsStore(dir).update({ openrouter: { apiKey: 'fixture', sensitiveModel: 'fixture-director' } });
  const { loras, upsert, assets } = labStore(dir);
  const row = upsert({ fileName: 'sky.safetensors', rating: 'excellent' });
  loras.save(row.id, { ...row, installStatus: 'installed' });
  writeFileSync(join(dir, 'sample.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  assets.save('prop', { id: 'prop', slotRole: 'prop', label: 'img-shot-4-1.png', fileName: 'sample.png', storagePath: 'sample.png',
    enabledByDefault: true, sortOrder: 0, mediaKind: 'image', mimeType: 'image/png', byteSize: 68, createdAt: '' });
  const other = upsert({ fileName: 'moon.safetensors', rating: 'good' });
  loras.save(other.id, { ...other, installStatus: 'installed' });
  const clip = join(home, 'mock.mp4');
  await runCommand(ffmpeg, ['-f', 'lavfi', '-i', 'color=blue:s=64x64:d=1', '-pix_fmt', 'yuv420p', clip]);
  const forms: FormData[] = [];
  let mode = 'success';
  let interrupted = 0;
  let requests = 0;
  const payloads: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === '/interrupt') { interrupted++; return Response.json({}); }
    if (path === '/api/ref2va') return Response.json({ origin: config.localH3.comfyUrl, capabilities: { fl2va: true } });
    if (path.endsWith('/result.mp4')) return new Response(new Uint8Array(readFileSync(clip)));
    if (init?.body instanceof FormData) {
      forms.push(init.body);
      if (mode === 'fail') return Response.json({ error: 'Mock H3 failure' }, { status: 400 });
      if (mode === 'cancel') return Response.json({ id: path.split('/').at(-1), prompt_id: 'mock', progressPercent: 30 }, { status: 202 });
      return Response.json({ id: path.split('/').at(-1), prompt_id: 'mock', url: path + '/result.mp4' });
    }
    if (!String(url).endsWith('/chat/completions')) return Response.json({ data: [] });
    requests++;
    await new Promise(resolve => setTimeout(resolve, 350));
    payloads.push(JSON.parse(String(init?.body)).messages.at(-1).content);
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
  for (const [locale, director, add, plan, batch, labels, options, roles] of [
    ['en-US', 'Adult Director', '+ Add asset', 'Build Workflow', 'Generate 6-section prompts for all shots',
      ['LoRA Pool', 'Style', 'Output Quality'], [
        'Portrait Fast · 352×640', 'Portrait Standard · 480×832', 'Portrait HD · 736×1280',
      ], ['Male', 'Female', 'Character', 'Scene', 'Prop', 'Ref']],
    ['zh-CN', '成人导演', '+ 添加素材', '拆解分镜工作流', '批量生成全镜 6 段提示词',
      ['LoRA 选材', '画风', '出品质量'], [
        '竖屏极速 · 352×640', '竖屏标准 · 480×832', '竖屏高清 · 736×1280',
      ], ['男主', '女主', '角色', '场景', '道具', '参考']],
  ] as const) {
    await server.providers.updateUserSettings({ locale });
    const { project, canvas } = await server.store.createProject({ name: locale, aspectRatio: '9:16' });
    await server.store.updateProject(project.id, { entities: ['陆远', '林舒', '林夜', '霓虹雨夜街头'].map((name, i) => ({
      id: 'entity-' + i, kind: i === 3 ? 'scene' : 'character', name, description: 'Test', visualPrompt: 'Anime',
    })) });
    const asset = await server.store.saveAssetBuffer(project.id, { filename: 'actor.png', kind: 'image',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
    const old = await server.store.saveAssetBuffer(project.id, { filename: 'old.png', kind: 'image',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
    await server.store.addNode(project.id, canvas.id, { type: 'image', position: { x: 20, y: 40 },
      data: { label: '镜头1-陆远伦敦雨街', status: 'completed', outputAssets: [asset],
        takeHistory: [{ id: 'old', prompt: '', createdAt: '', outputAssets: [old] }] } });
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
      assert.deepEqual(controls[2].options, options);
      assert.doesNotMatch(await page.$eval('.otv-h3', el => el.textContent), /[?\uFFFD]/);
      assert.equal(controls[2].value, 'portrait_fast');
      await page.waitForSelector('.otv-h3 small[role=status]');
      await click(add);
      await page.waitForSelector('.otv-h3-picker details:not([open])');
      assert.equal(await page.$eval('.otv-h3-picker .otv-h3-grid button', el => el.textContent), '镜头1-陆远伦敦雨街');
      assert.match(await page.$eval('.otv-h3-picker details summary', el => el.textContent), /(?:历史旧版图片|Historical takes) \(1\)/);
      assert.match(controls[1].options[0], /2D (Anime|动漫)/);
      await click('镜头1-陆远伦敦雨街');
      await page.waitForSelector('.otv-h3 small[role=status]', { hidden: true });
      await click(add);
      await click('img-shot-4-1.png');
      const role = '.otv-h3-strip select.nodrag.nowheel.nopan.cursor-pointer';
      await page.waitForSelector(role + '[aria-label$="img-shot-4-1.png"]');
      const position = () => page.$eval(selector, el => (el as HTMLElement).style.transform);
      const before = await position();
      assert.deepEqual(await page.$eval(role, el => Array.from((el as HTMLSelectElement).options, o => o.text)),
        roles);
      await page.select(role + '[aria-label$="镜头1-陆远伦敦雨街"]', 'male');
      await page.select(role + '[aria-label$="img-shot-4-1.png"]', 'female');
      const chip = selector + ' button.otv-node-entity-tag.nodrag.nowheel.nopan.cursor-pointer';
      await page.click(chip);
      await page.click(chip);
      assert.equal(await page.$eval(chip, el => el.getAttribute('aria-pressed')), 'false');
      await page.click(chip);
      await page.click(chip + ':nth-child(2)');
      assert.deepEqual(await page.$$eval(chip, els => els.map(el => [
        el.getAttribute('aria-pressed'), getComputedStyle(el).cursor,
      ])), [['true', 'pointer'], ['true', 'pointer'], ['false', 'pointer'], ['false', 'pointer']]);
      assert.equal(await position(), before);
      await click(plan);
      assert.match(await answerAppConfirmation(page, 'confirm'), /OpenRouter/);
      await page.waitForSelector('.otv-shot-mini');
      const graph = await server.store.getCanvas(project.id, canvas.id);
      assert.deepEqual(graph.nodes.map(n => n.type).sort(), ['director', 'editor', 'image', 'script', 'video', 'video']);
      const data = graph.nodes.find(n => n.type === 'director')!.data;
      assert.equal(data.prompt, 'Wa中lk');
      assert.deepEqual(data.selectedEntityIds, ['entity-0', 'entity-1']);
      assert.deepEqual(data.adultDirector?.references.map(r => r.role), ['male', 'female']);
      const request = payloads.at(-1)!;
      assert.deepEqual(JSON.parse(request).projectContext.entities.map((e: { name: string }) => e.name), ['陆远', '林舒']);
      assert.doesNotMatch(request, /林夜|霓虹雨夜街头/);
      for (const video of graph.nodes.filter(n => n.type === 'video')) {
        assert.equal(video.data.adultVideo?.qualityPreset, 'portrait_fast');
        assert.deepEqual(video.data.adultVideo?.references.map(r => [r.role, r.refId]), [['male', asset.relativePath], ['female', 'prop']]);
      }
      await page.$$eval('.otv-shot-mini', els => (els[1] as HTMLElement).click());
      await page.waitForSelector('select[name=lora] option[value="' + other.id + '"]');
      await page.select('select[name=lora]', other.id);
      const continuity = { 'en-US': 'prev_last_frame_first', 'zh-CN': 'prev_last_frame' }[locale];
      await page.select('select[name=continuity]', continuity);
      await page.$eval('.otv-shot-dialog button[type=submit]', el => (el as HTMLElement).click());
      const render = { 'en-US': 'Expand & Render All', 'zh-CN': '一键生成脚本并出片' }[locale];
      const meter = '.otv-batch-meter';
      mode = 'success';
      const initial = requests;
      assert.ok(graph.nodes.filter(n => n.type === 'video').every(n => !n.data.outputAssets?.length));
      await click(render);
      await answerAppConfirmation(page, 'confirm');
      await page.waitForSelector(meter + '[aria-valuemax="4"][aria-valuenow="1"]');
      await page.waitForSelector(meter + '[aria-valuenow="4"]', { timeout: 25000 });
      assert.equal(requests, initial + 2);
      const locked = continuity === 'prev_last_frame_first';
      const frame = locked ? 'ref-0.jpg' : 'ref-2.jpg';
      assert.ok((forms.at(-1)!.get(frame) as File).size > 0);
      await click(batch);
      assert.match(await answerAppConfirmation(page, 'confirm'), /OpenRouter/);
      await page.waitForSelector(meter + '[aria-valuemax="2"][aria-valuenow="2"]');
      await page.waitForFunction(() => [...document.querySelectorAll('.react-flow__node-script button')].some(el => el.textContent?.endsWith('#2')));
      await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.react-flow__node-script button')].find(el => el.textContent?.endsWith('#2'))?.click());
      await page.waitForSelector('.v2-detail[open] pre');
      assert.equal(await page.$eval('.otv-bar-run-btn', button => (button as HTMLButtonElement).disabled), false);
      const saved = await server.store.getCanvas(project.id, canvas.id);
      const second = saved.nodes.filter(n => n.type === 'video')[1].data.adultVideo!;
      assert.equal(second.loraId, other.id);
      assert.equal(second.continuityMode, continuity);
      assert.ok(second.expandTraceId);
      await page.locator('.v2-detail header button').click();
      const target = saved.nodes.filter(n => n.type === 'video')[1].id;
      await page.setViewport({ width: 3200, height: 2000 });
      await page.waitForSelector('.react-flow__node[data-id="' + target + '"]');
      const dock = '.otv-param-dock select:has(option[value="prev_last_frame"])';
      await page.$eval('.react-flow__node[data-id="' + target + '"]', el => (el as HTMLElement).click());
      await page.waitForSelector(dock);
      for (const value of ['none', continuity]) {
        const persisted = page.waitForResponse(response => response.url().endsWith('/canvases/' + canvas.id) &&
          ['PUT', 'PATCH'].includes(response.request().method()) && response.ok());
        await page.select(dock, value);
        await persisted;
        const changed = await server.store.getCanvas(project.id, canvas.id);
        assert.equal(changed.nodes.find(n => n.type === 'script')!.data.scriptShots![1].continuityMode, value);
        assert.equal(changed.edges.some(e => e.id === 'continuity-' + target), value !== 'none');
        assert.equal(changed.nodes.find(n => n.id === target)!.data.adultVideo!.ref2vaPromptEn, second.ref2vaPromptEn);
      }
      await server.store.updateCanvas(project.id, canvas.id, {
        edges: saved.edges.filter(e => e.id !== 'continuity-' + target),
      });
      await page.reload({ waitUntil: 'networkidle2' });
      const count = requests;
      await click(render);
      await answerAppConfirmation(page, 'confirm');
      await page.waitForSelector(meter + '[aria-valuemax="4"][aria-valuenow="2"]');
      await page.waitForSelector(meter + '[aria-valuenow="4"]', { timeout: 25000 });
      assert.equal(requests, count);
      if (locked) assert.equal(forms.at(-1)?.get('mode'), 'fl2va');
      else assert.match(String(forms.at(-1)?.get('prompt')), /<Picture 3> attribute_transfer/);
      assert.ok((forms.at(-1)!.get(frame) as File).size > 0);
      const rendered = await server.store.getCanvas(project.id, canvas.id);
      assert.ok(rendered.edges.some(e => e.id === 'continuity-' + target));
      for (const video of rendered.nodes.filter(n => n.type === 'video')) {
        assert.equal(video.data.takeHistory?.[video.data.activeTakeIndex!]?.providerId, 'local-minimax-h3');
      }
      const priorForms = forms.length;
      mode = 'cancel';
      await click(render);
      await answerAppConfirmation(page, 'confirm');
      for (let i = 0; forms.length === priorForms && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(forms.length, priorForms + 1);
      await page.$eval('.otv-prompt-progress .otv-h3-row button', el => (el as HTMLButtonElement).click());
      await page.waitForSelector('.otv-batch-actions button:enabled');
      assert.equal(forms.length, priorForms + 1);
      assert.match(await page.$eval('.otv-prompt-progress', el => el.textContent), /Cancelled|任务已取消/);
      mode = 'fail';
      await click(render);
      await answerAppConfirmation(page, 'confirm');
      await page.waitForSelector('.otv-prompt-progress [role=alert]');
      assert.equal(forms.length, priorForms + 2);
      await click(batch);
      await answerAppConfirmation(page, 'confirm');
      await page.waitForSelector(meter + '[aria-valuemax="2"][aria-valuenow="1"]');
      await page.$eval('.otv-prompt-progress .otv-h3-row button', el => (el as HTMLButtonElement).click());
      await page.waitForSelector('.otv-batch-actions button:enabled');
      assert.match(await page.$eval('.otv-prompt-progress', el => el.textContent), /Cancelled|任务已取消/);
      for (const payload of payloads.slice(-2)) {
        assert.match(payload, /<Picture 1> \(male\)/);
        assert.match(payload, /<Picture 2> \(female\)/);
      }
      assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /�|锟斤拷/);
      assert.deepEqual(errors, []);
    } catch (error) {
      t.diagnostic(JSON.stringify({ errors, requests, text: await page.evaluate(() => document.body.innerText.slice(-900)) }));
      throw error;
    } finally {
      await page.close();
    }
  }
  assert.equal(forms.length, 12);
  assert.equal(interrupted, 2);
  assert.ok(requests >= 12 && requests <= 14);
});
