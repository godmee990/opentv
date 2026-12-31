import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.ts';
import { runCommand } from '../server/child-processes.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { settingsStore } from '../server/v2/settings.ts';
import { v2Routes } from '../server/v2/routes.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { checkQualityOptions } from './helpers/v2-quality.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

test('screenwriter confirmation, serial rendering, playback, persistence and mode switching in both languages', async t => {
  const { executablePath } = browserTestConfig;
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg || !executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires Edge or Chrome, web/dist and FFmpeg');
  const home = mkdtempSync(join(tmpdir(), 'sequence-browser-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: join(home, 'empty'), PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0', FFMPEG_PATH: ffmpeg });
  const server = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(server);
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  const video = join(home, 'demo.mp4');
  await runCommand(ffmpeg, ['-f', 'lavfi', '-i', 'color=blue:s=64x64:d=1', '-pix_fmt', 'yuv420p', video]);
  for (const [locale, label, planning, elapsed, notice, upstream, cancelText, cancellingText] of [
    ['en-US','Multi-Shot Screenwriter','Planning multi-shot storyboard...','Elapsed ', 'English H3 submission updated', 'Upstream error','Cancel task','Cancelling...'],
    ['zh-CN','多镜编剧','正在调用 AI 编剧规划多镜剧本...','已耗时 ', '已同步更新英文 H3 提交版', '上游错误','取消任务','正在取消...'],
  ] as const) {
    const dir = join(home, locale);
    await server.providers.updateUserSettings({ locale });
    const config = settingsStore(dir).update({ openrouter: { apiKey: 'mock', sensitiveModel: 'fixture-director' } });
    const { loras, upsert, assets } = labStore(dir);
    const row = upsert({ fileName: 'sample.safetensors', rating: 'excellent' });
    loras.save(row.id, { ...row, installStatus: 'installed' });
    writeFileSync(join(dir, 'sample.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
    for (const slotRole of ['male', 'female'] as const) {
      assets.save(slotRole, { id: slotRole, slotRole, label: slotRole, fileName: 'sample.png', storagePath: 'sample.png',
        enabledByDefault: true, sortOrder: 0, mediaKind: 'image', mimeType: 'image/png', byteSize: 68, createdAt: '' });
    }
    const planGate = Promise.withResolvers<void>();
    let holdRender = true;
    let cancels = 0;
    let renderQuality = '';
    let invalidPlan = false;
    const translateGate = Promise.withResolvers<void>();
    let submitted: unknown;
    let hold: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    let calls = 0, renders = 0, writes = 0;
    const api = v2Routes(dir, async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/chat/completions')) {
        if (invalidPlan) return Response.json({ error: { message: 'Fixture failure' } }, { status: 400 });
        await planGate.promise;
        const plan = { storyBible: { castNotes: 'Two travelers' }, shots: ['setup','warmup','buildup'].map(phase => ({
          phase, title: phase, durationSec: 10, shotScript: 'Walk', loraId: row.id,
        })) };
        const prompt = (text: string) => ['subject_definitions','summary','retention_analysis','detailed_description',
          'overall_soundscape','non_diegetic_music'].map(k => k + ':\n' + text).join('\n');
        if (String(init?.body).includes('Translate into English')) {
          await translateGate.promise;
          return Response.json({ choices: [{ message: { content: prompt('Walk slowly') } }] });
        }
        const content = JSON.stringify(calls++ ? { ref2vaPromptZh: prompt('散步'), ref2vaPromptEn: prompt('Walk') } : plan);
        return Response.json({ choices: [{ message: { content: '```json\n' + content + '\n```' } }] });
      }
      if (path === '/api/ref2va') return Response.json({ origin: config.localH3.comfyUrl });
      if (path.endsWith('/result.mp4')) return new Response(new Uint8Array(readFileSync(video)));
      if (init?.body instanceof FormData) {
        if (holdRender) return Response.json({ id: path.split('/').at(-1), prompt_id: 'mock', progressPercent: 5 }, { status: 202 });
        renders++;
      }
      return Response.json({ id: path.split('/').at(-1), prompt_id: 'mock', url: path + '/result.mp4' });
    });
    await api.request('/loras/' + row.id + '/pipeline-fit', {
      method: 'PUT', body: JSON.stringify({ pipelineFitOverride: 'ref2va' }),
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    await page.setViewport({ width: locale === 'zh-CN' ? 960 : 1440, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.setRequestInterception(true);
    page.on('request', async req => {
      const path = new URL(req.url()).pathname;
      if (path.endsWith('/auth/status') || !path.startsWith('/api/v2/')) return req.continue();
      if (path.endsWith('/sequence/render')) renderQuality = JSON.parse(req.postData()!).qualityPreset;
      if (path.endsWith('/sequence/cancel')) cancels++;
      if (path.endsWith('/translate-en')) submitted = JSON.parse(req.postData()!);
      if (req.method() !== 'GET') {
        writes++;
        await hold?.promise;
      }
      const response = await api.request(path.slice('/api/v2'.length), {
        method: req.method(), body: req.postData(), headers: req.headers(),
      });
      return req.respond({ status: response.status, headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()) });
    });
    const click = async (selector: string) => {
      await page.waitForSelector(selector, { visible: true });
      await page.click(selector);
    };
    const open = async () => {
      await page.goto(url + '/settings/v2');
      await click('.v2-studio > .v2-actions button:nth-child(3)');
      await page.waitForSelector('[data-director=new]');
    };
    await open();
    await click('[data-director=new]');
    await click('[data-mode=sequence]:enabled');
    assert.equal(await page.$eval('[data-mode=sequence]', el => el.textContent), label);
    await page.waitForSelector('textarea[name=premise]:enabled');
    await page.type('textarea[name=premise]', 'A walk');
    const confirm = async (name: string) => {
      const selector = '[data-sequence=' + name + ']:enabled';
      const before = writes;
      await click(selector);
      await click('dialog.v2-batch[open] button:first-child');
      assert.equal(writes, before);
      await click(selector);
      await click('dialog.v2-batch[open] [data-confirm]');
    };
    await confirm('plan');
    await page.waitForSelector('.sequence-progress progress', { visible: true, timeout: 1500 });
    assert.ok(await page.$('[data-sequence=plan]:disabled'));
    const status = await page.$eval('.sequence-progress', el => el.textContent);
    assert.ok(status.includes(planning) && status.includes(elapsed));
    await page.waitForFunction(() => /[1-9]\d*s/.test(document.querySelector('[role=timer]')?.textContent ?? ''));
    planGate.resolve();
    await page.waitForSelector('[data-shot="3"]');
    const checkProgress = async (name: string, counter: string) => {
      hold = Promise.withResolvers<void>();
      try {
        if (name === 'stitch') await click('[data-sequence=stitch]:enabled');
        else await confirm(name);
        await page.waitForSelector('.sequence-progress progress', { visible: true, timeout: 1500 });
        assert.ok((await page.$eval('.sequence-progress', el => el.textContent)).includes(counter));
        assert.ok(await page.$('.sequence-progress [role=timer]'));
      } finally {
        hold.resolve();
        hold = undefined;
      }
    };
    await checkProgress('expand', '0 / 3');
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-shot="3"] [data-director=prompt-zh]')?.value.includes('散步'));
    await checkQualityOptions(page, '[data-sequence=quality]', locale);
    await page.select('[data-sequence=quality]:enabled', 'standard');
    const checkQuality = () => page.waitForFunction(() => {
      const selects = [...document.querySelectorAll<HTMLSelectElement>('[data-shot] select[name=qualityPreset]')];
      return selects.length === 3 && selects.every(el => el.selectedOptions[0].text.includes('832×480') && !el.matches(':disabled'));
    });
    await checkQuality();
    await open();
    await checkQuality();
    await confirm('render');
    await page.waitForFunction(() => document.querySelector('.sequence-progress')?.textContent?.includes('1 / 3'));
    const cancel = '.sequence-progress button:enabled';
    assert.equal(await page.$eval(cancel, el => el.textContent), cancelText);
    assert.equal(renderQuality, 'standard');
    hold = Promise.withResolvers<void>();
    await click(cancel);
    await page.waitForSelector('.sequence-progress button:disabled');
    assert.equal(await page.$eval('.sequence-progress button', el => el.textContent), cancellingText);
    hold.resolve();
    hold = undefined;
    await page.waitForSelector('.sequence-progress', { hidden: true });
    assert.equal(cancels, 1);
    holdRender = false;
    await checkProgress('render', '0 / 3');
    await page.waitForSelector('[data-shot="3"] video');
    await checkProgress('stitch', '0 / 3');
    await page.waitForSelector('[data-sequence=final]');
    const duration = await page.$eval('[data-sequence=final]', async node => {
      const video = node as HTMLVideoElement;
      await video.play();
      video.pause();
      return video.duration;
    });
    assert.ok(duration >= 2.9);
    await open();
    await page.waitForSelector('[data-sequence=final]');
    await page.$eval('img[src*="continuity-frames"]', node => node.scrollIntoView());
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('img[src*="continuity-frames"]')]
      .filter(a => a.naturalWidth).length >= 1);
    assert.equal(await page.$$eval('[data-shot]', rows => rows.length), 3);
    assert.equal(calls, 4);
    assert.equal(renders, 3);
    assert.doesNotMatch(await page.$eval('.rated', el => el.textContent), /\?{2}|\uFFFD/);
    assert.deepEqual([...errors], []);
    await checkProgress('polish', '2 / 3');
    await page.waitForSelector('.sequence-progress', { hidden: true });
    assert.equal(calls, 5);
    const first = '[data-shot="1"] ';
    const review = first + '[data-director=prompt-zh]';
    await click(review);
    await page.keyboard.down('Control');
    await page.keyboard.press('End');
    await page.keyboard.up('Control');
    await page.keyboard.sendCharacter('慢');
    const textZh = await page.$eval(review, node => (node as HTMLTextAreaElement).value);
    await click(first + '[data-director=translate]:enabled');
    await click('dialog.v2-batch[open] [data-confirm]');
    await page.waitForFunction(() => /[1-9]\d*\.\d+s|0\.[1-9]s/.test(
      document.querySelector('[data-shot="1"] [data-director=translate] + [role=status]')?.textContent ?? ''));
    assert.ok(textZh.endsWith('慢'));
    assert.deepEqual(submitted, { textZh });
    translateGate.resolve();
    await page.waitForSelector(first + '[data-director=translate]:enabled');
    assert.ok((await page.$eval(first.trim(), el => el.textContent)).includes(notice));
    await click(first + '[data-director=translate-trace]');
    await page.waitForSelector('dialog.v2-detail[open] pre');
    assert.ok(!(await page.$eval('dialog.v2-detail', el => el.textContent)).includes(upstream));
    await page.keyboard.press('Escape');
    await click(first + '[data-director=en]');
    assert.ok(await page.$eval(first + '[data-director=prompt]', el => (el as HTMLTextAreaElement).value.includes('Walk slowly')));
    assert.match(await page.$eval(first.trim(), el => el.textContent), /提示词就绪|Prompt ready/);
    const second = '[data-shot="2"] ';
    const selector = second + '[data-sequence=continuity]';
    assert.equal(await page.$(first + '[data-sequence=continuity]'), null);
    assert.deepEqual(await page.$$eval(selector + ' option', options => options.map(o => o.getAttribute('value'))),
      ['none', 'prev_last_frame', 'prev_last_frame_first']);
    await page.select(selector, 'prev_last_frame_first');
    const body = await page.$eval(second.trim(), el => el.textContent);
    assert.match(body, locale === 'zh-CN' ? /FL2VA · 首帧: prev_last_frame/ : /FL2VA · First frame: prev_last_frame/);
    assert.match(body, locale === 'zh-CN' ? /硬锁为第 0 帧/ : /Locks previous last frame as frame 0/);
    assert.match(body, locale === 'zh-CN' ? /该 LoRA 标记为 Ref2VA/ : /this LoRA is tagged Ref2VA/);
    assert.doesNotMatch(body, /\?{2}|\uFFFD/);
    assert.ok(await page.$(second + '[data-director=render]:enabled'));
    assert.ok(await page.$(second + 'img[src*="continuity-frames"]'));
    assert.equal(await page.$(second + '[data-sequence=polish]'), null);
    assert.ok(await page.$$eval(second + 'button:enabled', buttons =>
      buttons.some(b => /重抽尾帧|Extract again/.test(b.textContent))));
    assert.deepEqual([...errors], []);
    invalidPlan = true;
    const before = page.url();
    await confirm('plan');
    await click('.sequence-error button');
    const trace = await page.$eval('.sequence-error', el => el.textContent.match(/[\da-f-]{36}/)?.[0]);
    assert.ok(trace);
    await page.waitForFunction(id => document.querySelector('dialog.v2-detail[open]')?.textContent?.includes(id), {}, trace);
    assert.ok((await page.$eval('dialog.v2-detail', el => el.textContent)).includes(upstream));
    assert.equal(page.url(), before);
    await page.keyboard.press('Escape');
    await click('[data-mode=single]:enabled');
    await page.waitForSelector('.rated-chat');
    assert.deepEqual(errors.filter(message => !message.includes('502')), []);
    await page.close();
  }
});
