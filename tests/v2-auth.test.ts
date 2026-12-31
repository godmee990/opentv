import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer } from '../server/index.ts';
import { runCommand } from '../server/child-processes.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { hashPassword, signSessionToken, verifyPassword, verifySessionToken } from '../server/v2/auth.ts';
import { streamingAsrPath } from '../shared/streaming-asr.ts';
import { standaloneApiPrefix as api } from '../shared/api-prefix.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { browserTestConfig } from './helpers/browser.ts';

const random = () => randomBytes(24).toString('hex');
const admin = random();
const member = random();
const config = { enabled: true, sessionSecret: random(), adminPasswordHash: hashPassword(admin),
  memberPasswordHash: hashPassword(member), localOpsToken: random() };
const proxy = { 'x-forwarded-host': 'djmgr2.clbips.com', 'x-forwarded-proto': 'https', origin: 'https://djmgr2.clbips.com' };

async function setup(t: TestContext, endpoint?: string, ffmpeg?: string) {
  const home = mkdtempSync(join(tmpdir(), 'studio-access-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: home, OPENTV_VOICE_STREAMING_ASR_URL: endpoint, OPENTV_TELEMETRY: '0', PATH: browserTestConfig.path,
    FFMPEG_PATH: ffmpeg });
  const server = await createServer({ projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'),
    templatesPath: join(home, 'templates.json'), webDistDir: resolve('web/dist'), enableWatcher: false, tracking: { spmA: null } });
  fixture.trackStudio(server);
  const { url } = await server.listen(0, '127.0.0.1');
  const save = (value: object) => writeFileSync(join(home, 'auth.json'), JSON.stringify(value));
  const send = (path: string, headers: Record<string, string> = {}, method = 'GET', body?: unknown) =>
    fetch(url + api + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const login = (password: string, headers = {}) => send('/v2/auth/login', headers, 'POST', { password });
  return { server, url, home, fixture, save, send, login };
}

test('canvas last frame serves the blue tail to members and reuses the JPEG for admins', async t => {
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg) return t.skip('Requires FFmpeg');
  const { server, home, save, send, login } = await setup(t, undefined, ffmpeg);
  save(config);
  const { project } = await server.store.createProject({ name: 'Tail' });
  const relativePath = 'assets/videos/red blue.mp4';
  mkdirSync(join(project.rootDir, 'assets/videos'), { recursive: true });
  await runCommand(ffmpeg, ['-f', 'lavfi', '-i', 'color=red:s=64x64:d=1', '-f', 'lavfi', '-i', 'color=blue:s=64x64:d=1',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-pix_fmt', 'yuv420p', join(project.rootDir, relativePath)]);
  const url = (path = relativePath) => '/v2/canvas-adult/last-frame?' + new URLSearchParams({ projectId: project.id, relativePath: path });
  assert.equal((await send(url())).status, 401);
  const headers = { cookie: (await login(member)).headers.get('set-cookie')!.split(';')[0] };
  assert.equal((await send(url('assets/../outside.mp4'), headers)).status, 400);
  assert.equal((await send(url() + '&offset=16', headers)).status, 400);
  const preview = await send(url(), headers);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/jpeg');
  assert.equal(preview.headers.get('cache-control'), 'private, max-age=3600');
  const jpeg = Buffer.from(await preview.arrayBuffer());
  const cache = join(home, 'continuity');
  const file = join(cache, readdirSync(cache)[0]);
  utimesSync(file, 1, 1);
  const again = await send(url() + '&offset=0.15', { 'x-opentv-local-token': config.localOpsToken });
  assert.equal(again.status, 200);
  assert.deepEqual(Buffer.from(await again.arrayBuffer()), jpeg);
  assert.equal(statSync(file).mtimeMs, 1000);
  const pixel = async (data: Buffer) => {
    const input = join(home, 'preview.jpg');
    const output = join(home, 'pixel.rgb');
    writeFileSync(input, data);
    await runCommand(ffmpeg, ['-y', '-i', input, '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', output]);
    return readFileSync(output);
  };
  for (const data of [jpeg, Buffer.from(await (await send(url() + '&offset=0', headers)).arrayBuffer())]) {
    const [r, g, b] = await pixel(data);
    assert.ok(b > 220 && r < 30 && g < 30);
  }
  const [r, g, b] = await pixel(Buffer.from(await (await send(url() + '&offset=1.5', headers)).arrayBuffer()));
  assert.ok(r > 220 && g < 30 && b < 30);
});

test('salted passwords and signed sessions reject changes, expiration and revocation', () => {
  assert.notEqual(hashPassword(member), config.memberPasswordHash);
  assert.ok(verifyPassword(member, config.memberPasswordHash));
  assert.ok(!verifyPassword(admin, config.memberPasswordHash));
  assert.ok(!verifyPassword(member, 'bad'));
  const session = { role: 'member' as const, exp: Math.floor(Date.now() / 1000) + 60, ver: 1 };
  const token = signSessionToken(session, config.sessionSecret);
  assert.deepEqual(verifySessionToken(token, config.sessionSecret, 1), session);
  for (const bad of [token + 'x', signSessionToken({ ...session, exp: 1 }, config.sessionSecret)]) {
    assert.equal(verifySessionToken(bad, config.sessionSecret, 1), null);
  }
  assert.equal(verifySessionToken(token, config.sessionSecret, 2), null);
});

test('access reloads, protects both API mounts and media, and separates creative and admin operations', async t => {
  const { save, send, login, url, home } = await setup(t);
  for (const enabled of [undefined, false]) {
    if (enabled === false) save({ enabled });
    assert.deepEqual(await (await send('/v2/auth/status')).json(), { enabled: false, authenticated: true, role: 'admin' });
    assert.equal((await send('/projects')).status, 200);
  }
  save(config);
  assert.equal((await fetch(url)).status, 200);
  assert.deepEqual(await (await send('/v2/auth/status')).json(), { enabled: true, authenticated: false, role: null });
  for (const path of ['/v2/runpod/status', '/projects', '/opentv/projects', '/v2/settings', '/v2/loras', '/projects/p/assets/file', '/v2/lora-test/runs/id/video']) {
    const response = await send(path);
    assert.equal(response.status, 401, path);
    assert.equal((await response.json()).code, 'auth_required');
  }
  for (const path of ['/health', '/opentv/health']) assert.deepEqual(await (await send(path)).json(), { ok: true });
  assert.equal((await send('/projects', { 'x-opentv-local-token': random() })).status, 401);
  const ops = { 'x-opentv-local-token': config.localOpsToken };
  assert.ok((await (await send('/health', ops)).json()).projectsDir);
  assert.equal((await send('/v2/settings', ops, 'PUT', {})).status, 200);
  const result = await login(member, proxy);
  assert.equal((await result.json()).role, 'member');
  const cookie = result.headers.get('set-cookie')!;
  for (const part of ['HttpOnly', 'SameSite=Lax', 'Secure', 'Max-Age=604800', 'Path=/']) assert.ok(cookie.includes(part));
  const headers = { ...proxy, cookie: cookie.split(';')[0] };
  for (const path of ['/projects', '/v2/loras', '/v2/actions/poses', '/v2/prompts', '/v2/llm-logs']) {
    assert.equal((await send(path, headers)).status, 200, path);
  }
  for (const [method, path] of [['GET', '/v2/settings'], ['PUT', '/v2/runpod/settings'],
    ['POST', '/v2/runpod/stop'], ['POST', '/v2/runpod/switch'], ['DELETE', '/opentv/v2/runpod/pods/test'], ['PUT', '/v2/settings'], ['PATCH', '/settings'], ['POST', '/providers'],
    ['POST', '/v2/h3/ssh/check'], ['PUT', '/v2/h3/ssh'], ['POST', '/v2/loras/sync'], ['POST', '/v2/loras/id/install'],
    ['DELETE', '/v2/loras/id'], ['POST', '/v2/loras/purge-rejected'], ['PUT', '/opentv/v2/prompts/id'],
    ['POST', '/v2/prompts/id/reset'], ['POST', '/projects/link'], ['POST', '/projects']]) {
    const response = await send(path, headers, method, method === 'GET' ? undefined : { rootDir: home });
    assert.equal(response.status, 403, path);
    assert.equal((await response.json()).code, 'admin_required');
  }
  const created = await send('/projects', headers, 'POST', { name: 'Test' });
  assert.equal(created.status, 201);
  const { project, canvas } = await created.json();
  const prefix = '/projects/' + project.id;
  assert.equal((await send(prefix + '/canvases/' + canvas.id, headers)).status, 200);
  assert.equal((await send(prefix, headers, 'PATCH', { linkedExternal: true })).status, 403);
  assert.equal((await send(prefix + '/agent/sessions', headers)).status, 200);
  assert.equal((await send(prefix + '/canvases/' + canvas.id + '/run', headers, 'POST', { all: true })).status, 202);
  const folder = join(home, 'projects', project.id, 'assets', 'videos');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'test.mp4'), Buffer.alloc(256));
  const range = await send(prefix + '/assets/file?path=assets/videos/test.mp4', { ...headers, range: 'bytes=0-100' });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 101);
  const events = await send('/events', headers);
  assert.match(events.headers.get('content-type')!, /event-stream/);
  await events.body?.cancel();
  assert.equal((await send('/projects', { ...headers, origin: 'https://example.org' }, 'POST', {})).status, 403);
  const owner = await login(admin);
  assert.equal((await owner.json()).role, 'admin');
  const auth = { cookie: owner.headers.get('set-cookie')!.split(';')[0] };
  const secret = random();
  const update = await send('/v2/settings', auth, 'PUT', { runpodAuto: { apiKey: secret },
    localH3: { bridgeUrl: 'http://127.0.0.1:1' } });
  assert.equal(update.status, 200);
  assert.ok(!(await update.text()).includes(secret));
  for (const credential of [auth, ops]) {
    for (const path of ['/v2/settings', '/v2/runpod/status', '/v2/runpod/settings']) {
      const result = await send(path, credential);
      assert.equal(result.status, 200);
      assert.ok(!(await result.text()).includes(secret));
    }
  }
  assert.ok((await (await send('/health', auth)).json()).projectsDir);
  assert.match((await send('/v2/auth/logout', auth, 'POST')).headers.get('set-cookie')!, /Max-Age=0/);
  save({ ...config, tokenVersion: 1, adminPasswordHash: undefined });
  assert.equal((await send('/projects', headers)).status, 401);
  assert.equal((await login(member)).status, 200);
  assert.equal((await (await login(member)).json()).role, 'admin');
  save({ enabled: true });
  assert.equal((await send('/projects')).status, 503);
});

test('studio checks public Host and forwarded origin on reads and writes only with auth enabled', async t => {
  const { server, url, save } = await setup(t);
  const host = proxy['x-forwarded-host'];
  const request = (path: string, headers: Record<string, string>, body?: object, remoteAddress = '127.0.0.1') => {
    const socket = { remoteAddress, localPort: Number(new URL(url).port) };
    return server.app.fetch(new Request(url + api + path, {
      method: body ? 'POST' : 'GET', headers: { host, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }), { incoming: { socket } });
  };
  const status = '/v2/auth/status';
  const login = '/v2/auth/login';
  save({ enabled: false });
  assert.equal((await request(status, proxy)).status, 403);
  save(config);
  assert.equal((await request(status, proxy)).status, 200);
  assert.equal((await request(status, { origin: proxy.origin, 'x-forwarded-proto': 'https' })).status, 200);
  const response = await request(login, proxy, { password: admin });
  assert.equal(response.status, 200);
  const session = response.headers.get('set-cookie')!;
  for (const part of ['HttpOnly', 'SameSite=Lax', 'Secure']) assert.ok(session.includes(part));
  const headers = { ...proxy, cookie: session.split(';')[0] };
  for (const path of ['/v2/loras', '/projects']) assert.equal((await request(path, headers)).status, 200);
  assert.equal((await request('/v2/auth/logout', headers, {})).status, 200);
  const forwarded = { host: new URL(url).host, 'x-forwarded-host': 'studio.example , internal',
    'x-forwarded-proto': 'https , http', origin: 'https://studio.example' };
  assert.equal((await request(status, forwarded, undefined, '::ffff:127.0.0.1')).status, 200);
  assert.equal((await request(status, forwarded, undefined, '192.0.2.1')).status, 403);
  assert.equal((await request(status, { ...forwarded, origin: url }, undefined, '192.0.2.1')).status, 200);
  for (const bad of [{ origin: 'https://evil.example' }, { origin: 'http://' + host },
    { referer: 'https://evil.example/page' }] as Record<string, string>[]) {
    for (const path of [status, login]) {
      const denied = await request(path, { ...proxy, ...bad }, path === login ? {} : undefined);
      assert.equal(denied.status, 403);
      assert.deepEqual(await denied.json(), { error: 'Forbidden request source' });
    }
  }
});

test('login throttles five failed attempts per forwarded client', async t => {
  const { login, save } = await setup(t);
  save(config);
  const ip = { 'cf-connecting-ip': '192.0.2.1', 'x-forwarded-for': '192.0.2.2, 127.0.0.1' };
  for (let n = 4; n >= 0; n--) {
    const response = await login(random(), ip);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).remainingAttempts, n);
  }
  const denied = await login(admin, ip);
  assert.equal(denied.status, 429);
  assert.ok((await denied.json()).retryAfterSec > 0);
  assert.equal((await login(member, { 'x-forwarded-for': '192.0.2.1, 127.0.0.1' })).status, 429);
  assert.equal((await login(member, { 'x-forwarded-for': '192.0.2.2' })).status, 200);
});

test('proxy WebSocket requires credentials and same origin', async t => {
  const upstream = httpServer();
  upstream.listen(0, '::1');
  await once(upstream, 'listening');
  const address = upstream.address();
  assert.ok(address && typeof address !== 'string');
  const ws = new WebSocketServer({ server: upstream });
  ws.on('connection', socket => socket.on('message', data => socket.send(data)));
  const { url, fixture, save, login } = await setup(t, 'http://[::1]:' + address.port + '/voice');
  fixture.trackUpstream(upstream);
  save(config);
  const connect = (headers: Record<string, string>) => new WebSocket(url.replace(/^http/, 'ws') + streamingAsrPath,
    { headers, handshakeTimeout: 3000 });
  await assert.rejects(once(connect(proxy), 'open'), /401/);
  const cookie = (await login(member)).headers.get('set-cookie')!.split(';')[0];
  await assert.rejects(once(connect({ ...proxy, cookie, origin: 'https://example.org' }), 'open'), /403/);
  const client = connect({ ...proxy, host: proxy['x-forwarded-host'], cookie });
  await once(client, 'open');
  client.send('test');
  assert.equal((await once(client, 'message'))[0].toString(), 'test');
  client.close();
  await once(client, 'close');
});

test('bilingual access screen waits for status, signs in, signs out and handles a revoked session', async t => {
  const { executablePath } = browserTestConfig;
  if (!executablePath) return t.skip('Requires CHROME_PATH and web/dist');
  const { save, server, url, fixture } = await setup(t);
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, title, badge, logout, owner, languageButton] of [
    ['zh-CN', 'OpenTV 访问验证', '同伴成员', '退出', '管理员', 'first-child'],
    ['en-US', 'OpenTV Access', 'Member', 'Sign out', 'Admin', 'last-child'],
  ] as const) {
    save(config);
    await server.providers.updateUserSettings({ locale });
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    const paths: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith(api + '/')) paths.push(path);
    });
    const input = 'input[name="password"]';
    const signIn = async (password: string) => {
      await page.type(input, password);
      await page.keyboard.press('Enter');
    };
    const check = async (role: string) => {
      await page.waitForSelector('.studio-access-badge');
      const label = await page.$eval('.studio-access-badge', el => el.textContent);
      assert.ok(label?.includes(role) && label.includes(logout), label);
    };
    assert.equal((await page.goto(url + '/?lang=' + locale))?.status(), 200);
    await page.waitForSelector(input);
    assert.equal(await page.$eval('h1', el => el.textContent), title);
    assert.deepEqual(errors, []);
    assert.deepEqual([...new Set(paths)], [api + '/v2/auth/status']);
    await page.click('.studio-access-language button:last-child');
    assert.equal(await page.$eval('h1', el => el.textContent), 'OpenTV Access');
    await page.click('.studio-access-language button:' + languageButton);
    await signIn(random());
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent?.includes('4'));
    await signIn(member);
    await check(badge);
    await page.click('.studio-access-badge button');
    await page.waitForSelector(input);
    await signIn(admin);
    await check(owner);
    save({ ...config, tokenVersion: 1 });
    await page.click('[data-testid="nav-assets"]');
    await page.waitForSelector(input);
    await context.close();
  }
});


test('RunPod compute preferences, stock preview and member boundary in both locales', async t => {
  const { executablePath } = browserTestConfig;
  if (!executablePath) return t.skip('Requires CHROME_PATH and web/dist');
  const { save, server, url, fixture, send } = await setup(t);
  save(config);
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  const ops = { 'x-opentv-local-token': config.localOpsToken };
  await send('/v2/settings', ops, 'PUT', { localH3: { bridgeUrl: 'http://127.0.0.1:1' } });
  for (const [locale, title, recommended, reconnect] of [
    ['zh-CN', 'RunPod 算力调度', '首选推荐', '重新接入 8199'], ['en-US', 'RunPod Compute', 'Recommended', 'Reconnect 8199'],
  ] as const) {
    await server.providers.updateUserSettings({ locale });
    for (const role of ['admin', 'member'] as const) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.setViewport({ width: locale === 'zh-CN' ? 1280 : 960, height: 900 });
      await context.setCookie({ domain: new URL(url).hostname, path: '/', name: 'opentv_session', value: signSessionToken({
        role, exp: Math.floor(Date.now() / 1000) + 600, ver: 0,
      }, config.sessionSecret) });
      const errors: string[] = [];
      const requests: string[] = [];
      let failedStatus: object | undefined;
      let recovered = false;
      page.on('response', r => { if (r.status() >= 400) errors.push(role + ' ' + new URL(r.url()).pathname); });
      page.on('pageerror', e => errors.push(String(e)));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.setRequestInterception(true);
      page.on('request', req => {
        const path = new URL(req.url()).pathname;
        if (path.includes('/v2/runpod/')) requests.push(path);
        const reply = (data: object) => req.respond({ contentType: 'application/json', body: JSON.stringify(data) });
        if (path.endsWith('/runpod/reconnect')) {
          recovered = true;
          return reply({});
        }
        if (failedStatus && path.endsWith('/runpod/status')) return reply({ ...failedStatus, bridgeOnline: recovered });
        if (path.endsWith('/runpod/catalog')) return reply({ dataCenterId: 'DC1', candidates: [{
          id: 'Fixture GPU', hourlyUsd: 1.6, memoryInGb: 48, stockStatus: 'High', recommended: true,
        }], rejected: [], pods: [{ id: 'existing', name: 'fixture', gpu: 'Fixture GPU', hourlyUsd: 1.6, status: 'RUNNING' }] });
        if (path.endsWith('/runpod/provision')) {
          if (JSON.parse(req.postData()!).dryRun !== true) errors.push('Unexpected paid request');
          return reply({ gpuTypeId: 'Fixture GPU', hourlyUsd: 1.6, templateId: 'demo', networkVolumeId: 'volume', dataCenterId: 'DC1' });
        }
        return req.continue();
      });
      await page.goto(url + '/settings/v2');
      const click = async (selector: string) => {
        await page.waitForSelector(selector, { visible: true });
        await page.click(selector);
      };
      await click('[data-rp="tab"]');
      assert.equal(await page.$eval('[data-rp="tab"]', e => e.textContent), title);
      if (role === 'member') {
        await page.waitForSelector('[data-rp="restricted"]');
        assert.equal(await page.$('.rp-panel'), null);
        assert.deepEqual(requests, []);
      } else {
        const field = '.rp-panel input[name="templateId"]';
        await click(field);
        await page.keyboard.press('End');
        await page.type(field, 'demo');
        const second = await page.$eval('.rp-gpu:nth-of-type(3) label', e => e.textContent?.trim());
        await click('.rp-gpu button:last-child');
        const saved = page.waitForResponse(r => r.url().endsWith('/runpod/settings') && r.request().method() === 'PUT');
        await click('[data-rp="save"]');
        const result = await (await saved).json();
        assert.equal(result.preferredGpuIds[0], second);
        assert.ok(result.templateId.endsWith('demo'));
        await page.waitForSelector('[data-rp="catalog"]:enabled');
        await click('[data-rp="catalog"]');
        await page.waitForSelector('.rp-panel tbody');
        assert.ok((await page.$eval('.rp-panel', e => e.textContent))?.includes(recommended));
        await page.waitForSelector('[data-rp="launch"]:enabled');
        await click('[data-rp="launch"]');
        await page.waitForSelector('.rp-panel dialog[open]');
        assert.match((await page.$eval('.rp-panel dialog', e => e.textContent))!, /Fixture GPU.*1\.6.*volume.*demo/s);
        await click('[data-rp="dismiss"]');
        await page.waitForSelector('.rp-panel dialog', { hidden: true });
        failedStatus = { settings: result, activePodId: 'fixture', comfyOnline: true, events: [],
          job: { phase: 'failed', failedPhase: 'switching_bridge', elapsedSeconds: 1, reason: 'ENOENT' } };
        const retry = '[data-rp="reconnect"]';
        await page.waitForSelector(retry);
        assert.equal(await page.$eval(retry, el => el.textContent), reconnect);
        assert.match(await page.$eval('.lab-progress', el => el.textContent ?? ''), /(?:计费|billing).*ENOENT/);
        await click(retry);
        await page.waitForFunction(() => /已恢复|restored/.test(document.querySelector('.lab-progress')?.textContent ?? ''));
        assert.equal(requests.filter(path => path.endsWith('/reconnect')).length, 1);
        assert.equal(requests.filter(path => path.endsWith('/provision')).length, 1);
      }
      assert.doesNotMatch(await page.$eval('.v2-studio', el => el.textContent ?? ''), /\?{2}|\uFFFD|Ã.|â€/);
      assert.deepEqual(errors, []);
      await context.close();
    }
  }
});

test('home GPU controls use confirmed team operations across roles, widths and languages', async t => {
  const { executablePath } = browserTestConfig;
  if (!executablePath) return t.skip('Requires CHROME_PATH and web/dist');
  const { save, server, url, fixture } = await setup(t);
  save(config);
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--disable-gpu'] });
  for (const [locale, start, warning, waiting] of [
    ['zh-CN', '一键开机', '立即中断', '等待 Pod 启动'], ['en-US', 'Start GPU', 'interrupt', 'Starting pod'],
  ] as const) {
    await server.providers.updateUserSettings({ locale });
    for (const role of ['member', 'admin'] as const) {
      const context = await browser.createBrowserContext();
      await context.setCookie({ domain: new URL(url).hostname, path: '/', name: 'opentv_session',
        value: signSessionToken({ role, ver: 0, exp: Math.floor(Date.now() / 1000) + 600 }, config.sessionSecret) });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const errors: string[] = [];
      page.on('pageerror', () => errors.push('page error'));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.type()); });
      const calls: string[] = [];
      let mode = 'disabled';
      await page.setRequestInterception(true);
      page.on('request', req => {
        const path = new URL(req.url()).pathname;
        if (!path.includes('/v2/runpod/')) return req.continue();
        const action = path.split('/').at(-1)!;
        const data = JSON.parse(req.postData() || '{}');
        const reply = (value: object) => req.respond({ contentType: 'application/json', body: JSON.stringify(value) });
        if (action === 'status') {
          const active = ['online', 'failed'].includes(mode);
          return reply({ settings: { apiKeyConfigured: mode !== 'disabled', idleShutdownEnabled: true },
            activePodId: active ? 'pod12345' : undefined, activePodGpu: 'NVIDIA A100 80GB PCIe', activePodHourlyUsd: 2.09,
            busy: true, comfyOnline: active, bridgeOnline: mode === 'online', remainingIdleSeconds: 1984,
            events: [{ phase: 'creating_pod', at: 1000 }], job: mode === 'progress' ? { phase: 'waiting_pod_running', elapsedSeconds: 24 }
              : mode === 'failed' ? { phase: 'failed', elapsedSeconds: 55, failedPhase: 'switching_bridge', reason: 'ENOENT' } : undefined });
        }
        calls.push(action);
        if (action === 'offers') return reply({ gpuTypeId: 'NVIDIA A100 80GB PCIe', hourlyUsd: 2.09 });
        if (action === 'provision' && data.confirmed && data.hourlyUsd === 2.09) mode = 'progress';
        if (action === 'reconnect') mode = 'online';
        if (action === 'terminate' && data.podId === 'pod12345' && data.confirmed && data.confirmInterrupt) mode = 'offline';
        return reply({});
      });
      const wait = (selector: string) => page.waitForSelector(selector, { visible: true });
      const click = async (selector: string) => { await wait(selector); await page.click(selector); };
      const panel = '.team-gpu';
      const fit = async () => {
        for (const width of [1280, 1440, 1920, 960]) {
          await page.setViewport({ width, height: 900 });
          assert.ok(await page.evaluate(() => {
            const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
            const gpu = rect('.team-gpu');
            const chat = rect('[data-testid=community-chat]');
            const stars = rect('[data-testid=github-stars-link]');
            return gpu.right <= chat.left && chat.right <= stars.left && stars.right <= innerWidth &&
              Math.abs(gpu.top - chat.top) < 5 && document.documentElement.scrollWidth <= innerWidth;
          }), role + locale + width);
        }
      };
      await page.goto(url + '/');
      await wait('[data-gpu=start]:disabled');
      assert.equal(await page.$eval('[data-gpu=start]', e => e.textContent), start);
      mode = 'offline';
      await page.reload();
      await click('[data-gpu=start]:enabled');
      await wait('.gpu-confirm[open]');
      assert.match(await page.$eval('.gpu-confirm', e => e.textContent ?? ''), /A100.*2\.09/);
      assert.deepEqual(calls, ['offers']);
      await click('[data-gpu=confirm]');
      await page.waitForFunction(label => document.querySelector('.team-gpu')?.textContent?.includes(label), {}, waiting);
      await click('[data-gpu=status]');
      await wait('.gpu-details progress');
      mode = 'failed';
      await page.reload();
      await wait('[data-gpu=reconnect]');
      await fit();
      await click('[data-gpu=status]');
      await wait('.gpu-details [role=alert]');
      assert.match(await page.$eval('.gpu-details', e => e.textContent ?? ''), /ENOENT/);
      await page.keyboard.press('Escape');
      await click('.team-gpu [data-gpu=reconnect]');
      await wait('[data-status=online]');
      await fit();
      await click('.team-gpu [data-gpu=reset]');
      await wait('.gpu-notice');
      await click('.team-gpu [data-gpu=end]');
      await wait('[data-gpu=confirm]:disabled');
      assert.ok((await page.$eval('.gpu-confirm', e => e.textContent ?? '')).includes(warning));
      assert.doesNotMatch(await page.$eval(panel, e => e.textContent ?? ''), /\?{2}|\uFFFD|Ã.|â€/);
      await click('.gpu-confirm input');
      await click('[data-gpu=confirm]:enabled');
      await wait('[data-gpu=start]');
      assert.deepEqual(calls, ['offers', 'provision', 'reconnect', 'touch', 'terminate']);
      assert.deepEqual(errors, []);
      await context.close();
    }
  }
});
