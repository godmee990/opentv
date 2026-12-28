import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { importH3, readCard } from '../server/lora-source.ts';
import { catalog, checkStack, clearInstall, recordInstall, recordResult, saveNotes, syncFiles } from '../server/lora-library.ts';
import { checkConnection, getPod, verifyWeight } from '../server/lora-pod.ts';
import { slotFor } from '../shared/lora.ts';
import { loraRoutes } from '../server/lora-routes.ts';

const sha = 'a'.repeat(40);
const sha256 = 'b'.repeat(64);
const card = '---\nlicense: mit\ntags:\n- sky\n---\n# Sky\n**Model Type**: LORA\n**Base Model**: MiniMax H3\n**Trigger Words**: Blue, Cloud\n## Gallery\n<img src="https://image.civitai.com/demo"><video src="https://evil.example/x">\n# Other\n**Base Model**: SD\n**Trigger Words**: Wrong';
const siblings = ['1/2/sky.safetensors', '1/3/sky.safetensors', '1/3/sky2.safetensors'].map((rfilename, i) =>
  ({ rfilename, size: 42, lfs: { sha256: i === 1 ? 'c'.repeat(64) : sha256 } }));
const source = () => importH3(async url => {
  if (String(url).includes('/raw/' + sha)) return new Response(card);
  if (String(url).includes('/revision/' + sha)) return Response.json({ sha, siblings: [
    ...siblings, { rfilename: '1/2/README.md' }, { rfilename: '1/3/README.md' },
  ] });
  return Response.json({ sha });
});

test('pinned metadata keeps variants, ignores other models and untrusted media', async () => {
  const files = await source();
  assert.equal(new Set(files.map(f => f.id)).size, 3);
  assert.deepEqual(files[0].triggers, ['Blue', 'Cloud']);
  assert.deepEqual(files[0].tags, ['sky']);
  assert.equal(files[0].license, 'mit');
  assert.equal(files[0].gallery.length, 1);
  assert.deepEqual(readCard('# Sky\n**Model Type**: LORA\n**Base Model**: MiniMax H3\n## Description\n**Trigger Words**: Wrong').triggers, []);
  assert.equal(readCard(card + '\n' + card).compatible, false);
  await assert.rejects(importH3(async () => Response.json({ sha, siblings: [{ ...siblings[0], rfilename: '../bad.safetensors' }] })));
});

test('library survives resync, failed refresh and reopen, with isolated and clearable grades', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lora-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { configPath: join(root, 'config.json'), listProviders: async () => [], getAgentProviderApiKey: async () => undefined };
  const app = loraRoutes(config, root, false, source);
  assert.equal((await app.request('/install', { method: 'POST' })).status, 403);
  assert.equal((await app.request('/sync', { method: 'POST' })).status, 200);
  const { id } = catalog(root).files[0];
  const personal = { grade: 'excellent', notes: 'Sky', name: '', description: '', tags: '', example: '', favorite: true };
  assert.equal((await app.request('/notes', { method: 'POST', body: JSON.stringify({ id, revision: sha, personal }) })).status, 200);
  assert.equal((await app.request('/sync', { method: 'POST' })).status, 200);
  const restarted = loraRoutes(config, root, false, async () => { throw Error('offline'); });
  assert.equal((await restarted.request('/sync', { method: 'POST' })).status, 400);
  const { files } = await (await restarted.request('/')).json();
  assert.deepEqual(files[0].personal, personal);
  assert.equal(files[1].personal, undefined);
  assert.throws(() => saveNotes(root, id, { ...personal, grade: 'other' }));
  saveNotes(root, id, { ...personal, grade: undefined });
  assert.equal(catalog(root).files[0].personal?.grade, undefined);
  assert.equal(catalog(root).files[0].personal?.notes, 'Sky');
});

test('a verified pod, volume, digest, size and ComfyUI registration are required for selection', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pod-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pod = { pod: 'demo', login: 'demo-user', volume: 'disk', identity: join(root, 'key'), projectsRoot: root };
  await writeFile(join(root, 'lora-runpod.json'), JSON.stringify(pod));
  await assert.rejects(getPod(join(root, 'config.json'), [], root));
  const files = await source();
  syncFiles(root, files);
  const name = 'sky.safetensors';
  const mock = async (args: string[], input: string) => {
    assert.ok(args.includes('StrictHostKeyChecking=yes') && args.includes('-tt'));
    const script = Buffer.from(input.split(' ')[1], 'base64').toString();
    assert.ok(script.includes('RUNPOD_POD_ID') && script.includes('RUNPOD_VOLUME_ID=disk'));
    assert.ok(script.includes(sha256) && script.includes('sha256sum -c') && script.includes('stat -c %s'));
    return name + '\r\r\n' + script.split('echo ').at(-1)! + '\r\n';
  };
  const info = async () => Response.json({ LoraLoaderModelOnly: { input: { required: { lora_name: [[name]] } } } });
  await assert.rejects(verifyWeight(pod, files[0], async () => 'checksum mismatch', info));
  await assert.rejects(verifyWeight(pod, files[0], mock, async () => new Response('', { status: 404 })));
  assert.equal(await verifyWeight(pod, files[0], mock, info), name);
  const existing = '[Sky] Blue + (HD)! v1.2.safetensors';
  assert.equal(await verifyWeight(pod, { ...files[0], path: '1/2/' + existing }, async (args, input) => {
    const script = Buffer.from(input.split(' ')[1], 'base64').toString();
    assert.ok(script.indexOf('c62f189a') < script.indexOf('helper --check'));
    assert.ok(script.includes("name='" + existing + "'") && script.includes('%20Blue%20%2B'));
    return (await mock(args, input)).replace(name, existing);
  }, async () => Response.json({ LoraLoaderModelOnly: { input: { required: { lora_name: [[existing]] } } } })), existing);
  for (const bad of ['../sky', 'bad\nname', "bad'name", 'bad;name', '$(id)', '`id`', 'bad\\name', 'bad|name']) {
    await assert.rejects(verifyWeight(pod, { ...files[0], path: bad + '.safetensors' }, mock, info), /Invalid weight/);
  }
  const legacy = 'h3-' + sha256 + '.safetensors';
  recordInstall(root, 'demo/disk', files[0], legacy);
  const old = slotFor(catalog(root, 'demo/disk').files[0]);
  assert.equal(await verifyWeight(pod, files[0], async (args, input) => {
    const script = Buffer.from(input.split(' ')[1], 'base64').toString();
    assert.ok(script.includes('ln -T --') && !script.includes('/resolve/'));
    return mock(args, input);
  }, info, legacy, undefined, undefined, true), name);
  recordInstall(root, 'demo/disk', files[0], name);
  clearInstall(root, 'demo/disk', files[0].id);
  recordInstall(root, 'demo/disk', files[0], name);
  for (const conflict of [name, legacy, name.toUpperCase()]) {
    assert.throws(() => recordInstall(root, 'demo/disk', files[1], conflict), /Filename conflict/);
  }
  const library = catalog(root, 'demo/disk');
  const slot = slotFor(library.files[0]);
  checkStack(library.files, [slot]);
  assert.equal(checkStack(library.files, [old])[0].installed, legacy);
  const { approvedWeight } = await import(new URL('../scripts/local-h3/ref2va.mjs', import.meta.url).href);
  const config = join(root, 'config.json');
  const base = 'https://demo-8188.proxy.runpod.net';
  assert.equal(approvedWeight(config, base, old), true);
  assert.equal(approvedWeight(config, base, slot), true);
  assert.ok(!approvedWeight(config, base, { ...slot, sha256: 'f'.repeat(64) }));
  assert.ok(!approvedWeight(config, 'https://other-8188.proxy.runpod.net', slot));
  await verifyWeight(pod, files[0], async (args, input) => {
    assert.ok(!Buffer.from(input.split(' ')[1], 'base64').toString().includes('/resolve/'));
    return mock(args, input);
  }, info, name);
  assert.throws(() => checkStack(catalog(root, 'demo/other').files, [slot]));
  assert.throws(() => checkStack(library.files, [{ ...slot, sha256: 'c'.repeat(64) }]));
  syncFiles(root, files.slice(1));
  assert.throws(() => checkStack(catalog(root, 'demo/disk').files, [slot]));
});

test('only marked transfer bytes survive split SSH chunks and long paths fit the PTY', async () => {
  const pod = { pod: 'demo', login: 'demo-test', volume: 'disk', identity: 'key', projectsRoot: 'mock' };
  const [file] = await source();
  const name = 'sky.safetensors';
  const progress: unknown[] = [];
  await verifyWeight(pod, { ...file, path: '山'.repeat(480) + '/sky.safetensors' }, async (_args, input, _signal, send) => {
    const lines = input.split('\n');
    assert.ok(lines.every(line => line.length < 4096));
    const script = Buffer.from(lines.filter(line => line.startsWith('echo ')).map(line => line.split(' ')[1]).join(''), 'base64').toString();
    assert.ok(script.indexOf('c62f189a') < script.indexOf('export -f curl'));
    assert.ok(script.includes('stat -c %s -- "$part"'));
    const marker = script.split('echo ').at(-1)!;
    for (const chunk of ['noise 55\n', marker.slice(0, 8), marker.slice(8) + ' downloading\r\r\n' + marker + ' 2',
      '1\r\n' + marker + ' 999\n' + marker + ' checking\r\n']) send?.(chunk);
    return name + '\n' + marker + '\n';
  }, async () => Response.json({ LoraLoaderModelOnly: { input: { required: { lora_name: [[name]] } } } }),
  undefined, undefined, state => progress.push(state));
  assert.deepEqual(progress, [{ phase: 'downloading' }, { phase: 'downloading', bytes: 21 }, { phase: 'checking' }, { phase: 'registering' }]);
});

test('installation state belongs to the selected pod and revision and failed verification clears success', async t => {
  const root = await mkdtemp(join(tmpdir(), 'progress-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, 'config.json');
  const target = (volume: string) => writeFile(join(root, 'lora-runpod.json'), JSON.stringify({
    pod: 'demo', login: 'demo-user', volume, identity: join(root, 'key'), projectsRoot: root,
  }));
  await target('disk');
  const files = await source();
  syncFiles(root, files);
  const [file] = files;
  const name = 'sky.safetensors';
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const app = loraRoutes({ configPath, getAgentProviderApiKey: async () => undefined, listProviders: async () => [{
    id: 'local-minimax-h3', kind: 'local-video', name: 'mock', enabled: true, notes: 'engine=comfyui;ref2va=companion',
    baseUrl: 'https://demo-8188.proxy.runpod.net',
  }] }, root, true, source, async (_pod, _file, _cmd, _fetch, existing, _signal, report) => {
    calls++;
    if (existing) {
      report?.({ phase: 'checking' });
      throw Error('private diagnostic');
    }
    report?.({ phase: 'downloading', bytes: 21 });
    started.resolve();
    await release.promise;
    return name;
  });
  const run = () => app.request('/install', { method: 'POST', body: JSON.stringify({ id: file.id, revision: file.revision }) });
  const pending = run();
  await started.promise;
  const state = async () => (await (await app.request('/')).json()).files[0];
  assert.deepEqual((await state()).progress, { phase: 'downloading', bytes: 21 });
  assert.equal((await run()).status, 409);
  const duplicate = files.find(other => other.id !== file.id && other.sha256 === file.sha256)!;
  assert.equal((await app.request('/install', { method: 'POST', body: JSON.stringify(duplicate) })).status, 409);
  assert.equal(calls, 1);
  await target('other');
  assert.deepEqual(await (await app.request('/progress')).json(), []);
  release.resolve();
  assert.equal((await pending).status, 400);
  await target('disk');
  assert.equal((await state()).installed, undefined);
  assert.equal((await run()).status, 200);
  assert.equal((await state()).installed, name);
  assert.equal((await app.request('/install', { method: 'POST', body: JSON.stringify(files[1]) })).status, 409);
  assert.equal((await state()).installed, name);
  assert.equal((await run()).status, 400);
  assert.deepEqual((await state()).progress, { phase: 'failed', at: 'checking' });
  assert.equal((await state()).installed, undefined);
  assert.equal((await app.request('/install', { method: 'POST', body: JSON.stringify({ ...file, verifyOnly: true }) })).status, 409);
  assert.equal((await run()).status, 200);
  syncFiles(root, [{ ...file, revision: 'e'.repeat(40) }]);
  assert.throws(() => saveNotes(root, file.id, { name: 'stale', description: '', tags: '', example: '', notes: '', favorite: false }, file.revision));
  assert.equal((await state()).personal, undefined);
  assert.equal((await state()).progress, undefined);
  assert.equal((await run()).status, 409);
});

test('removing history clears only the matching cover and cannot be undone by choosing a project take', async t => {
  const root = await mkdtemp(join(tmpdir(), 'history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = await source();
  syncFiles(root, files);
  const [first, other] = files;
  const stack = [first, other].map(f => slotFor({ ...f, installed: 'sky.safetensors', available: true, results: [] }));
  const result = { project: 'lake', node: 'shot', take: 'clip', elapsed: 15,
    asset: { id: 'video', name: 'video.mp4', kind: 'video' as const, createdAt: new Date().toISOString(), relativePath: 'media/video.mp4' },
    render: { prompt: 'lake', seed: 123, stack } };
  recordResult(root, result);
  recordResult(root, { ...result, take: 'other' });
  const personal = { grade: 'good', cover: result.take, notes: 'sky', example: '', tags: '', name: '', description: '', favorite: true };
  for (const f of [first, other]) saveNotes(root, f.id, personal);
  const app = loraRoutes({ configPath: join(root, 'config.json'), listProviders: async () => [], getAgentProviderApiKey: async () => undefined }, root, false);
  const remove = async (revision = sha) => (await app.request('/remove-result', {
    method: 'POST', body: JSON.stringify({ id: first.id, revision, take: result.take }),
  })).status;
  assert.equal(await remove('stale'), 409);
  assert.equal(await remove(), 200);
  assert.equal(await remove(), 404);
  assert.throws(() => saveNotes(root, first.id, personal, sha));
  recordResult(root, { ...result, chosen: true });
  const [a, b] = catalog(root).files;
  assert.deepEqual(a.results.map(r => r.take), ['other']);
  assert.deepEqual({ ...a.personal, cover: a.personal?.cover }, { ...personal, cover: undefined });
  assert.deepEqual(b.personal, personal);
  assert.equal(b.results.length, 2);
});

test('changing pods needs a matching checked login and explicit save against unchanged settings', async t => {
  const root = await mkdtemp(join(tmpdir(), 'binding-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'lora-runpod.json');
  const old = { pod: 'old', login: 'old-test', volume: 'disk', identity: join(root, 'private'), projectsRoot: root };
  const base = 'https://demo-8188.proxy.runpod.net/';
  const provider = { id: 'local-minimax-h3', kind: 'local-video' as const, name: 'H3', enabled: true,
    notes: 'engine=comfyui;ref2va=companion', baseUrl: base };
  const config = { configPath: join(root, 'config.json'), listProviders: async () => [provider], getAgentProviderApiKey: async () => undefined };
  const [file] = await source();
  syncFiles(root, [file]);
  recordInstall(root, 'old/disk', file, 'sky.safetensors');
  let calls = 0;
  const app = loraRoutes(config, root, true, source, undefined, async pod => {
    calls++;
    return checkConnection(pod, async (args, input) => {
      assert.equal(args.at(-1), 'demo-user@ssh.runpod.io');
      const script = Buffer.from(input.split(' ')[1], 'base64').toString();
      assert.doesNotMatch(script, /curl|resolve\/|huggingface/);
      assert.match(script, /helper --check/);
      const marker = script.split('echo ').at(-1)!.split(';')[0];
      return '\x1b[?2004l' + (script.includes('\necho\n') ? '\r\n' : '') + marker + '\r\n';
    }, async url => {
      assert.equal(url, base + 'object_info/LoraLoaderModelOnly');
      return Response.json({ LoraLoaderModelOnly: { input: { required: { lora_name: [[]] } } } });
    });
  });
  const state = async () => (await app.request('/')).json();
  const submit = async (body: object) => (await app.request('/connection', { method: 'POST', body: JSON.stringify(body) })).json();
  assert.equal((await loraRoutes(config, root, false).request('/connection', { method: 'POST' })).status, 404);
  assert.equal((await state()).podIssue, 'settings');
  await assert.rejects(readFile(path));
  await writeFile(path, JSON.stringify({ ...old, projectsRoot: join(root, 'wrong') }));
  assert.equal((await submit({ login: 'demo-user' })).error, 'settings');
  await writeFile(path, JSON.stringify(old));
  for (const url of [base + 'path', base + '?x', base.replace('https', 'http'), base.replace('.net', '.net.example')]) {
    provider.baseUrl = url;
    assert.equal((await submit({ login: 'demo-user' })).error, 'provider');
  }
  provider.baseUrl = base;
  assert.equal((await state()).podIssue, 'mismatch');
  for (const login of ['old-user', 'demo-user;echo', 'ssh demo-user@other', 'demo-user -V', 'demo-']) {
    assert.equal((await submit({ login })).error, 'login');
  }
  assert.equal(calls, 0);
  const checked = await submit({ login: 'ssh demo-user@ssh.runpod.io' });
  assert.ok(checked.ticket);
  assert.doesNotMatch(JSON.stringify(checked), /private|user|disk/);
  assert.equal(await readFile(path, 'utf8'), JSON.stringify(old));
  provider.baseUrl = base.replace('demo', 'other');
  assert.equal((await submit({ ticket: checked.ticket })).error, 'changed');
  provider.baseUrl = base;
  await writeFile(path, JSON.stringify({ ...old, volume: 'new' }));
  assert.equal((await submit({ ticket: checked.ticket })).error, 'changed');
  await writeFile(path, JSON.stringify(old));
  const { ticket } = await submit({ login: 'demo-user' });
  assert.deepEqual(await submit({ ticket }), { checked: true });
  assert.equal((await submit({ ticket })).error, 'changed');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { ...old, pod: 'demo', login: 'demo-user' });
  const reopened = await (await loraRoutes(config, root, true).request('/')).json();
  assert.equal(reopened.podReady, true);
  assert.equal(reopened.files[0].installed, undefined);
  assert.equal(catalog(root, 'old/disk').files[0].installed, 'sky.safetensors');
});

test('a new binding reuses a matching weight and leaves a conflicting file untouched', async t => {
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
  if (!existsSync(bash) || process.platform === 'darwin') return t.skip('Requires Bash and GNU coreutils');
  const root = await mkdtemp(join(tmpdir(), 'reuse-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pod = { pod: 'demo', login: 'demo-user', volume: 'disk', identity: join(root, 'key'), projectsRoot: root };
  const name = 'sky.safetensors';
  const file = { ...(await source())[0], size: 4, sha256: createHash('sha256').update('blue').digest('hex') };
  const mock = async (_args: string[], input: string) => {
    const script = Buffer.from(input.split(' ')[1], 'base64').toString();
    const body = script.slice(script.indexOf("name='"));
    assert.ok(body.startsWith("name='sky.safetensors'"));
    const sandbox = ['set -euo pipefail', 'dir=.', 'findmnt() { echo /workspace; }',
      'helper() { touch download; exit 1; }', body].join('\n');
    return execFileSync(bash, ['--noprofile', '--norc'], {
      cwd: root, input: sandbox, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
    });
  };
  const info = async () => Response.json({ LoraLoaderModelOnly: { input: { required: { lora_name: [[name]] } } } });
  await writeFile(join(root, name), 'blue');
  assert.equal(await verifyWeight(pod, file, mock, info), name);
  await writeFile(join(root, name), 'gray');
  await assert.rejects(verifyWeight(pod, file, mock, info));
  assert.equal(await readFile(join(root, name), 'utf8'), 'gray');
  assert.equal(existsSync(join(root, 'download')), false);
});
