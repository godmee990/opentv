import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createServer } from '../server/index.ts';
import { getMediaToolStatus, resolveMediaBinaries, stitchClips, videoEncoderArgs } from '../server/media/ffmpeg.ts';
import type { AssetRef, CanvasNode } from '../shared/types.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

const exec = promisify(execFile);

test('missing tools report an unavailable encoder on Windows', { skip: process.platform !== 'win32' }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'missing-media-'));
  manageOpenDesignFixture(t, home).setEnvironment({ HOME: home, USERPROFILE: home, PATH: home });
  assert.equal((await getMediaToolStatus()).ffmpegAvailable, false);
  await assert.rejects(stitchClips({ clips: [{ path: 'unused' }], outputPath: join(home, 'out.mp4') }),
    /ffmpeg binary not found/);
});

test('editor stitches portrait clips with and without audio using explicit tools outside PATH', async t => {
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  if (!ffmpeg || !ffprobe) return t.skip('Requires FFmpeg and FFprobe');
  const home = mkdtempSync(join(tmpdir(), 'editor media-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: join(home, 'studio'), PATH: home, OPENTV_TELEMETRY: '0', FFMPEG_PATH: ffmpeg, FFPROBE_PATH: ffprobe });
  const server = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(server);
  const { url } = await server.listen(0, '127.0.0.1');
  const health = await (await fetch(url + '/api/health')).json();
  assert.equal(health.ffmpegAvailable && health.ffprobeAvailable, true);
  assert.equal(health.ffmpegPath, ffmpeg);
  assert.equal(health.ffprobePath, ffprobe);
  const { executablePath } = browserTestConfig;
  const browser = executablePath && existsSync('web/dist/index.html')
    ? await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] }) : undefined;
  for (const [locale, label] of [['en-US', 'Quick Stitch'], ['zh-CN', '快速合成']] as const) {
    await server.providers.updateUserSettings({ locale });
    const { project, canvas } = await server.store.createProject({ name: locale, aspectRatio: '9:16' });
    const base = url + '/api/projects/' + project.id;
    const endpoint = base + '/canvases/' + canvas.id + '/stitch?wait=1';
    const paths = Array.from({ length: 6 }, (_, i) => 'assets/videos/shot-' + i + '.mp4');
    const nodes: CanvasNode[] = [];
    for (const [i, rel] of paths.entries()) {
      await exec(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=352x640:r=24:d=1',
        ...(i % 2 ? [] : ['-f', 'lavfi', '-i', 'sine=sample_rate=32000:duration=1', '-ac', '2', '-c:a', 'aac']),
        ...await videoEncoderArgs(ffmpeg, 352, 640, 24), '-pix_fmt', 'yuv420p', join(project.rootDir, rel)]);
      const asset = await server.store.registerExistingAsset(project.id, rel, {
        kind: 'video', category: 'video', name: rel, durationSec: 1, source: 'uploaded',
      });
      nodes.push({ id: 'video-' + i, type: 'video', position: { x: 0, y: i * 150 },
        data: { label: rel, nodeType: 'video', status: 'completed', outputAssets: [asset] } });
    }
    await server.store.updateCanvas(project.id, canvas.id, {
      nodes: [...nodes, { id: 'editor', type: 'editor', position: { x: 450, y: 0 },
        data: { label: 'Editor', nodeType: 'editor', status: 'idle', width: 360, height: 640, aspectRatio: '9:16' } }],
      edges: nodes.map(n => ({ id: 'edge-' + n.id, source: n.id, target: 'editor' })),
    });
    async function check(asset: AssetRef) {
      const response = await fetch(base + '/assets/file?path=' + encodeURIComponent(asset.relativePath),
        { headers: { Range: 'bytes=0-31' } });
      assert.equal(response.status, 206);
      assert.equal((await response.arrayBuffer()).byteLength, 32);
      const file = join(project.rootDir, asset.relativePath);
      const { stdout } = await exec(ffprobe!, ['-v', 'error', '-show_streams', '-of', 'json', file]);
      const { streams } = JSON.parse(stdout);
      assert.equal(streams[0].codec_name, 'h264');
      assert.equal(streams[0].width * 16, streams[0].height * 9);
      assert.ok(Math.abs(Number(streams[0].duration) - paths.length) < 0.1);
      assert.equal(streams[1].codec_name, 'aac');
      const { stdout: pcm } = await exec(ffmpeg!, ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-',
        '-map', '0:a', '-ar', '8000', '-ac', '1', '-f', 'u8', '-'], { encoding: 'buffer' });
      assert.ok(pcm.length >= paths.length * 8000 - 800);
      for (const i of paths.keys()) {
        const samples = pcm.subarray(i * 8000 + 1000, i * 8000 + 7000);
        assert.equal(samples.some(x => Math.abs(x - 128) > 3), i % 2 === 0);
      }
    }
    async function stitch(body: object) {
      const result = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId: 'editor', ...body }) });
      const data = await result.json();
      assert.equal(result.status, 200, JSON.stringify(data));
      await check(data.asset);
    }
    if (browser) {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(String(e)));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id, { waitUntil: 'networkidle2' });
      await page.waitForSelector('.react-flow__node-editor button');
      await page.evaluate(text => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!.click(), label);
      await page.waitForSelector('.react-flow__node-editor .otv-video-stage');
      assert.doesNotMatch(await page.content(), /未检测到本地 FFmpeg|Install FFmpeg/);
      const saved = await server.store.getCanvas(project.id, canvas.id);
      await check(saved.nodes.find(n => n.id === 'editor')!.data.outputAssets![0]);
      assert.deepEqual(errors, []);
      await page.close();
    } else {
      await stitch({ clipPaths: paths, audioPaths: [] });
    }
    await stitch({ timeline: { aspectRatio: '9:16', resolution: '720p', fps: 24, subtitles: [],
      clips: paths.map((assetPath, startSec) => ({ track: 'video', assetPath, startSec, durationSec: 1 })) } });
  }
});
