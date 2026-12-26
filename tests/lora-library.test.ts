import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { importH3, readCard } from '../server/lora-source.ts';
import { catalog, checkStack, recordInstall, saveNotes, syncFiles } from '../server/lora-library.ts';
import { getPod, verifyWeight } from '../server/lora-pod.ts';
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
  assert.equal((await app.request('/notes', { method: 'POST', body: JSON.stringify({ id, personal }) })).status, 200);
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
  const name = 'h3-' + sha256 + '.safetensors';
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
  const existing = 'sky.safetensors';
  assert.equal(await verifyWeight(pod, files[0], async (args, input) => {
    const script = Buffer.from(input.split(' ')[1], 'base64').toString();
    assert.ok(script.indexOf('c62f189a') < script.indexOf('helper --check'));
    assert.ok(script.includes('name=sky.safetensors'));
    return (await mock(args, input)).replace(name, existing);
  }, async () => Response.json({ LoraLoaderModelOnly: { input: { required: { lora_name: [[existing]] } } } })), existing);
  recordInstall(root, 'demo/disk', files[0], name);
  const library = catalog(root, 'demo/disk');
  const slot = slotFor(library.files[0]);
  checkStack(library.files, [slot]);
  const { approvedWeight } = await import(new URL('../scripts/local-h3/ref2va.mjs', import.meta.url).href);
  const config = join(root, 'config.json');
  const base = 'https://demo-8188.proxy.runpod.net';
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
