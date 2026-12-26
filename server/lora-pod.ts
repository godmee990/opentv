import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, isAbsolute, resolve } from 'node:path';
import { spawnManaged } from './child-processes.ts';
import { digest, safeName, turbo, type LoraFile, type LoraSlot } from '../shared/lora.ts';
import { catalog, checkStack } from './lora-library.ts';
import { encodedPath } from './lora-source.ts';
import { usesRef2vaCompanion } from './providers/local-ref2va.ts';
import type { ProviderConfig } from '../shared/types.ts';

export interface Pod {
  pod: string;
  volume: string;
  login: string;
  identity: string;
  projectsRoot: string;
}

export function binding(pod: Pod) {
  return pod.pod + '/' + pod.volume;
}

export async function getPod(config: string, providers: ProviderConfig[], root?: string) {
  const pod: Pod = JSON.parse(await readFile(join(dirname(config), 'lora-runpod.json'), 'utf8'));
  const provider = providers.find(p => p.id === 'local-minimax-h3');
  if (typeof pod.pod !== 'string' || typeof pod.volume !== 'string' || typeof pod.login !== 'string' ||
      !provider?.enabled || !usesRef2vaCompanion(provider, 'local/minimax-h3-ref2va') ||
      !/^[a-z0-9]+$/.test(pod.pod) || !/^[a-zA-Z0-9-]+$/.test(pod.volume) ||
      !/^[a-zA-Z0-9-]+$/.test(pod.login) || !pod.login.startsWith(pod.pod + '-') ||
      !isAbsolute(pod.identity) || !isAbsolute(pod.projectsRoot) || (root && resolve(root) !== resolve(pod.projectsRoot)) ||
      provider.baseUrl?.replace(/\/+$/, '') !== 'https://' + pod.pod + '-8188.proxy.runpod.net') {
    throw Error('Check RunPod settings');
  }
  return pod;
}

async function ssh(args: string[], input: string) {
  const child = spawnManaged('ssh.exe', args, { stdio: ['pipe', 'pipe', 'ignore'], timeout: 1200000 });
  let output = '';
  return new Promise<string>((accept, reject) => {
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdout.on('data', chunk => { output = (output + chunk).slice(-8192); });
    child.on('close', code => code === 0 ? accept(output) : reject(Error('SSH failed')));
    child.stdin.end(input);
  });
}

export async function verifyWeight(pod: Pod, file: LoraFile, command = ssh, request = fetch, installed?: string) {
  const local = file.revision === 'local';
  const name = installed ?? (local ? file.path : 'h3-' + file.sha256 + '.safetensors');
  if (!safeName.test(name) || name.toLowerCase() === turbo || !file.compatible || !digest.test(file.sha256) ||
      !Number.isSafeInteger(file.size) || file.size < 1 ||
      (!local && !/^[a-f0-9]{40}$/.test(file.revision))) throw Error('Invalid weight');
  const path = '/workspace/ComfyUI/models/loras/' + name;
  const url = 'https://huggingface.co/Sentinel7/h3/resolve/' + file.revision + '/' + encodedPath(file.path);
  const marker = randomUUID();
  const helper = '/workspace/opentv/runpod-volume.sh';
  const script = [
    'set -eu',
    'test "$RUNPOD_POD_ID" = ' + pod.pod,
    'export RUNPOD_VOLUME_ID=' + pod.volume,
    helper + ' --check',
    'test "$(realpath -m ' + path + ')" = ' + path,
    'test "$(findmnt -n -T /workspace/ComfyUI/models/loras -o TARGET)" = /workspace',
    ...(local || installed ? [] : ['test -e ' + path + ' || ' + helper + " '" + url + "' " + file.sha256 + ' ' + path]),
    'test -f ' + path + ' && test ! -L ' + path + ' || exit 1',
    'test "$(stat -c %s ' + path + ')" = ' + file.size,
    'echo "' + file.sha256 + '  ' + path + '" | sha256sum -c -',
    'echo ' + marker,
  ].join('\n');
  const out = await command(['-F', 'none', '-tt', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=20', '-i', pod.identity, pod.login + '@ssh.runpod.io'],
    'echo ' + Buffer.from(script).toString('base64') + ' | base64 -d | bash\nexit $?\n');
  if (!out.split(/\r?\n/).includes(marker)) throw Error('Weight verification failed');
  const res = await request('https://' + pod.pod + '-8188.proxy.runpod.net/object_info/LoraLoaderModelOnly',
    { redirect: 'error', signal: AbortSignal.timeout(15000) });
  const names = res.ok && (await res.json()).LoraLoaderModelOnly.input.required.lora_name[0];
  if (!Array.isArray(names) || !names.includes(name)) throw Error('Refresh ComfyUI models');
  return name;
}

export async function verifyInstalled(config: string, provider: ProviderConfig, stack: LoraSlot[], signal?: AbortSignal) {
  const pod = await getPod(config, [provider]);
  const files = checkStack(catalog(pod.projectsRoot, binding(pod)).files, stack);
  for (const file of files) {
    signal?.throwIfAborted();
    await verifyWeight(pod, file, ssh, fetch, file.installed);
  }
}
