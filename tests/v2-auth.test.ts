import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer } from '../server/index.ts';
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

async function setup(t: TestContext, endpoint?: string) {
  const home = mkdtempSync(join(tmpdir(), 'studio-access-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, USERPROFILE: home, TEMP: home, TMP: home, OPENTV_HOME: home,
    OPENTV_V2_DATA_DIR: home, OPENTV_VOICE_STREAMING_ASR_URL: endpoint, OPENTV_TELEMETRY: '0', PATH: browserTestConfig.path });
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
  for (const path of ['/projects', '/opentv/projects', '/v2/settings', '/v2/loras', '/projects/p/assets/file', '/v2/lora-test/runs/id/video']) {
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
  for (const [method, path] of [['PUT', '/v2/settings'], ['PATCH', '/settings'], ['POST', '/providers'],
    ['POST', '/v2/h3/ssh/check'], ['PUT', '/v2/h3/ssh'], ['POST', '/v2/loras/sync'], ['POST', '/v2/loras/id/install'],
    ['DELETE', '/v2/loras/id'], ['POST', '/v2/loras/purge-rejected'], ['PUT', '/opentv/v2/prompts/id'],
    ['POST', '/v2/prompts/id/reset'], ['POST', '/projects/link'], ['POST', '/projects']]) {
    const response = await send(path, headers, method, { rootDir: home });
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
  assert.equal((await send('/v2/settings', auth, 'PUT', {})).status, 200);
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
