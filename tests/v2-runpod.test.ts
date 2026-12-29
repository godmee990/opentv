import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { syncCatalog } from '../server/v2/catalog.ts';
import { installRoutes } from '../server/v2/install-routes.ts';
import { labStore } from '../server/v2/lab-store.ts';
import { runPod } from '../server/v2/runpod.ts';
import { settingsStore } from '../server/v2/settings.ts';

test('RunPod script preserves a colliding weight, verifies reuse and reports remote failures', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = { podId: 'fixture', networkVolumeId: 'q3gzmbb472', sshUser: 'mock', sshKeyPath: join(dir, 'key'),
    sshPort: 22, remoteLorasDir: '/workspace/loras', sshHost: 'mock' };
  const fileName = 'same (1).safetensors';
  const sha256 = createHash('sha256').update('new').digest('hex');
  const item = labStore(dir).upsert({ fileName, sha256, fileSizeBytes: 3, downloadUrl: 'https://huggingface.co/file' });
  const alt = 'h3-' + sha256 + '.safetensors';
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  async function install(curl = 'printf new > "${!#}"', python = 'true', volume = 'q3gzmbb472') {
    return runPod(target, item, undefined, async (_, script, report) => {
      const stub = [
        'RUNPOD_POD_ID=fixture',
        'findmnt() { if test "${!#}" = TARGET; then echo /workspace; else echo /networkvolumes/' + volume + '; fi; }',
        'python3() { ' + python + '; }', 'curl() { ' + curl + '; }', 'sleep() { command sleep 0.01; }',
      ];
      const result = spawnSync(bash, ['--noprofile', '--norc'], { cwd: dir, encoding: 'utf8',
        input: [...stub, script.replace('dir=/workspace/loras', 'dir=$(pwd -P)')].join('\n') });
      for (const line of result.stdout.split(/\r?\n/)) report(line);
      if (result.status !== 0) throw Error('SSH failed');
    });
  }
  await assert.rejects(install('false', 'true', 'wrong'), /volume_mismatch/);
  await assert.rejects(install('false'), /download_failed/);
  await assert.rejects(install('printf bad > "${!#}"'), /sha256_mismatch/);
  await assert.rejects(install(undefined, 'false'), /safetensors_invalid/);
  item.fileSizeBytes = 4;
  await assert.rejects(install(), /size_mismatch/);
  item.fileSizeBytes = 3;
  assert.equal(await install(), fileName);
  assert.equal(await install('false'), fileName);
  writeFileSync(join(dir, fileName), 'other version');
  assert.equal(await install(), alt);
  assert.equal(await install('false'), alt);
  writeFileSync(join(dir, alt), 'corrupt');
  await assert.rejects(install('false'), /download_failed/);
  assert.equal(readFileSync(join(dir, alt), 'utf8'), 'corrupt');
  assert.equal(await install(), alt);
  assert.equal(readFileSync(join(dir, alt + '.~1~'), 'utf8'), 'corrupt');
  assert.equal(readFileSync(join(dir, fileName), 'utf8'), 'other version');
  assert.equal(readFileSync(join(dir, alt), 'utf8'), 'new');
  assert.ok(!readdirSync(dir).some(name => name.startsWith('.opentv.')));
});

test('ComfyUI discovery, transfer and catalog refresh retain the verified alternate name', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pod-route-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = settingsStore(dir).update({ localH3: { sshUser: 'mock', sshKeyPath: join(dir, 'key') } }).localH3;
  const { upsert, loras } = labStore(dir);
  const sha256 = 'a'.repeat(64);
  const alt = 'h3-' + sha256 + '.safetensors';
  const item = upsert({ fileName: 'same.safetensors', sha256, downloadUrl: 'https://huggingface.co/file' });
  const api = installRoutes(dir, dir, async url => Response.json(String(url).endsWith('/models/loras')
    ? [alt] : { origin: config.comfyUrl }), undefined, async () => alt);
  api.install(item.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loras.get(item.id).installedFileName, alt);
  const status = await api.request('/loras/' + item.id + '/install-status');
  assert.equal((await status.json()).fileName, alt);
  assert.equal(syncCatalog(dir, dir, config, [item.fileName, alt]).count, 1);
  assert.equal(loras.get(item.id).installedFileName, alt);
});
