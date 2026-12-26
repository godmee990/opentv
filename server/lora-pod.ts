import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, isAbsolute, resolve } from 'node:path';
import { spawnManaged } from './child-processes.ts';
import { digest, safeName, isTurbo, type LoraFile, type LoraSlot, type LoraTransfer } from '../shared/lora.ts';
import { catalog, checkStack } from './lora-library.ts';
import { encodedPath } from './lora-source.ts';
import { detectLocalVideoEngine } from '../shared/local-video-engine.ts';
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
      !provider?.enabled || provider.kind !== 'local-video' || detectLocalVideoEngine(provider) !== 'comfyui' ||
      !/^[a-z0-9]+$/.test(pod.pod) || !/^[a-zA-Z0-9-]+$/.test(pod.volume) ||
      !/^[a-zA-Z0-9-]+$/.test(pod.login) || !pod.login.startsWith(pod.pod + '-') ||
      !isAbsolute(pod.identity) || !isAbsolute(pod.projectsRoot) || (root && resolve(root) !== resolve(pod.projectsRoot)) ||
      provider.baseUrl?.replace(/\/+$/, '') !== 'https://' + pod.pod + '-8188.proxy.runpod.net') {
    throw Error('Check RunPod settings');
  }
  return pod;
}

async function ssh(args: string[], input: string, signal?: AbortSignal, stream?: (chunk: string) => void) {
  signal?.throwIfAborted();
  const child = spawnManaged('ssh.exe', args, {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, signal, timeout: 1200000,
  });
  let output = '';
  return new Promise<string>((accept, reject) => {
    child.on('error', reject);
    child.stdin.on('error', error => {
      child.kill();
      reject(error);
    });
    child.stdout.on('data', chunk => {
      stream?.(String(chunk));
      output = (output + chunk).slice(-8192);
    });
    child.on('close', code => code === 0 ? accept(output) : reject(Error('SSH failed')));
    child.stdin.write(input);
  });
}

export async function verifyWeight(pod: Pod, file: LoraFile, command = ssh, request = fetch, installed?: string, signal?: AbortSignal,
  report?: (state: LoraTransfer) => void) {
  const local = file.revision === 'local';
  const name = installed ?? (local ? file.path : 'h3-' + file.sha256 + '.safetensors');
  if (!safeName.test(name) || isTurbo(name) || !file.compatible || !digest.test(file.sha256) ||
      !Number.isSafeInteger(file.size) || file.size < 1 ||
      (!local && !/^[a-f0-9]{40}$/.test(file.revision))) throw Error('Invalid weight');
  const basename = file.path.split('/').at(-1)!;
  if (isTurbo(basename)) throw Error('Turbo is already applied');
  const existing = !local && !installed && safeName.test(basename) ? basename : name;
  const url = 'https://huggingface.co/Sentinel7/h3/resolve/' + file.revision + '/' + encodedPath(file.path);
  const marker = randomUUID();
  const monitor = report && !local && !installed;
  const script = [
    'set -euo pipefail',
    'test "$RUNPOD_POD_ID" = ' + pod.pod,
    'export RUNPOD_VOLUME_ID=' + pod.volume,
    'bytes=$(base64 -w0 /workspace/opentv/runpod-volume.sh)',
    'test "$(echo "$bytes" | base64 -d | sha256sum | cut -d" " -f1)" = c62f189a22dfbaa25c556dd06cf42e2c6e0dc35e64bd3ff7ac488b5316540d4d',
    'helper() { echo "$bytes" | base64 -d | bash -s -- "$@"; }',
    'helper --check',
    ...(monitor ? [
      'export tag=' + marker,
      'curl() {',
      '  echo "$tag downloading"',
      '  command curl "$@" &',
      '  local pid=$!',
      '  while kill -0 "$pid" 2>/dev/null; do',
      '    echo "$tag $(stat -c %s -- "$part")"',
      '    sleep 1',
      '  done',
      '  wait "$pid" || return 1',
      '  echo "$tag checking"',
      '}',
      'export -f curl',
    ] : []),
    'dir=/workspace/ComfyUI/models/loras',
    'test "$(realpath "$dir")" = "$dir"',
    'test "$(findmnt -n -T "$dir" -o TARGET)" = /workspace',
    'name=' + existing,
    'test ! -L "$dir/$name"',
    'if ! test -e "$dir/$name"; then name=' + name + '; fi',
    'path="$dir/$name"',
    'test ! -L "$path"',
    ...(local || installed ? [] : ['test -e "$path" || helper \'' + url + "' " + file.sha256 + ' "$path"']),
    ...(report ? ['echo "' + marker + ' checking"'] : []),
    'test -f "$path"',
    'test ! -L "$path"',
    'test "$(findmnt -n -T "$path" -o TARGET)" = /workspace',
    'test "$(stat -c %s "$path")" = ' + file.size,
    'echo "' + file.sha256 + '  $path" | sha256sum -c -',
    'echo "$name"',
    'echo ' + marker,
  ].join('\n');
  let partial = '';
  const stream = (chunk: string) => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop()!.slice(-128);
    for (const line of lines) {
      if (!line.startsWith(marker + ' ')) continue;
      const value = line.slice(marker.length + 1).trim();
      if (value === 'checking' || value === 'downloading') report?.({ phase: value });
      else if (/^\d+$/.test(value) && Number(value) <= file.size) report?.({ phase: 'downloading', bytes: Number(value) });
    }
  };
  const encoded = Buffer.from(script).toString('base64');
  const input = encoded.length <= 3800 ? 'echo ' + encoded :
    '(\n' + encoded.match(/.{1,3000}/g)!.map(part => 'echo ' + part).join('\n') + '\n)';
  const out = await command(['-F', 'none', '-tt', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=12', '-i', pod.identity, pod.login + '@ssh.runpod.io'],
    input + ' | base64 -d | bash; exit $?\n', signal, report && stream);
  const lines = out.replaceAll('\r', '').split('\n');
  const verified = lines[lines.indexOf(marker) - 1];
  if (verified !== name && verified !== existing) throw Error('Weight verification failed');
  report?.({ phase: 'registering' });
  const res = await request('https://' + pod.pod + '-8188.proxy.runpod.net/object_info/LoraLoaderModelOnly',
    { redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
  const names = res.ok && (await res.json()).LoraLoaderModelOnly.input.required.lora_name[0];
  if (!Array.isArray(names) || !names.includes(verified)) throw Error('Refresh ComfyUI models');
  return verified;
}

export async function verifyInstalled(config: string, provider: ProviderConfig, stack: LoraSlot[], signal?: AbortSignal) {
  const pod = await getPod(config, [provider]);
  const files = checkStack(catalog(pod.projectsRoot, binding(pod)).files, stack);
  for (const file of files) {
    signal?.throwIfAborted();
    await verifyWeight(pod, file, ssh, fetch, file.installed, signal);
  }
}
