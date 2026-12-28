import { randomUUID } from 'node:crypto';
import { atomicWrite } from './agent-models/engine/io.ts';
import { readConfigBytes } from './providers/private-config.ts';
import type { PodCheck } from '../shared/lora.ts';
import { dirname, join, isAbsolute, resolve } from 'node:path';
import { spawnManaged } from './child-processes.ts';
import { digest, hashedName, safeName, isTurbo, type LoraFile, type LoraSlot, type LoraTransfer } from '../shared/lora.ts';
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

async function settings(config: string, providers: ProviderConfig[], root?: string) {
  const provider = providers.find(p => p.id === 'local-minimax-h3');
  const target = provider?.baseUrl?.match(/^https:\/\/([a-z0-9]+)-8188\.proxy\.runpod\.net\/?$/)?.[1];
  if (!target || !provider?.enabled || provider.kind !== 'local-video' || detectLocalVideoEngine(provider) !== 'comfyui') {
    return { error: 'provider' } as const;
  }
  const path = join(dirname(config), 'lora-runpod.json');
  try {
    const raw = (await readConfigBytes(path))?.toString('utf8');
    if (!raw) return { error: 'settings' } as const;
    const pod: Pod = JSON.parse(raw);
    if (typeof pod.pod === 'string' && /^[a-z0-9]+$/.test(pod.pod) &&
        typeof pod.volume === 'string' && /^[a-zA-Z0-9-]+$/.test(pod.volume) &&
        isAbsolute(pod.identity) && !/[\x00-\x1f]/.test(pod.identity) && isAbsolute(pod.projectsRoot) &&
        (!root || resolve(root) === resolve(pod.projectsRoot))) return { target, path, raw, pod };
  } catch {
    return { error: 'settings' } as const;
  }
  return { error: 'settings' } as const;
}

function matches(pod: Pod, target: string) {
  return pod.pod === target && typeof pod.login === 'string' &&
    /^[a-z0-9]+-[a-zA-Z0-9]+$/.test(pod.login) && pod.login.startsWith(target + '-');
}

export async function podStatus(config: string, providers: ProviderConfig[], root?: string) {
  const state = await settings(config, providers, root);
  if (state.error) return state;
  return matches(state.pod, state.target) ? { pod: state.pod } : { error: 'mismatch' } as const;
}

export async function getPod(config: string, providers: ProviderConfig[], root?: string) {
  const state = await podStatus(config, providers, root);
  if (!state.pod) throw Error('Check RunPod settings');
  return state.pod;
}

export function podConnection(config: string, root: string, providers: () => Promise<ProviderConfig[]>, check = checkConnection) {
  let pending: { ticket: string; raw: string; pod: Pod; expires: number } | undefined;
  return async (body: Record<string, unknown>): Promise<PodCheck> => {
    const state = await settings(config, await providers(), root);
    if (state.error) return state;
    if (Object.keys(body).length !== 1) return { error: 'login' };
    if ('ticket' in body) {
      if (!pending || pending.ticket !== body.ticket || pending.expires < Date.now() ||
          pending.raw !== state.raw || pending.pod.pod !== state.target) return { error: 'changed' };
      const next = pending.pod;
      pending = undefined;
      try {
        await atomicWrite(state.path, JSON.stringify(next, null, 2) + '\n', async () => {
          const current = await settings(config, await providers(), root);
          if (current.error || current.raw !== state.raw || current.target !== next.pod) throw Error('Binding changed');
        }, 'required');
        return { checked: true };
      } catch {
        return { error: 'save' };
      }
    }
    if (typeof body.login !== 'string') return { error: 'login' };
    const login = /^(?:ssh +)?([a-z0-9]+-[a-zA-Z0-9]+)@ssh\.runpod\.io$/.exec(body.login)?.[1] ?? body.login;
    const pod = body.login ? { ...state.pod, pod: state.target, login } : state.pod;
    if (!matches(pod, state.target)) return { error: body.login ? 'login' : 'mismatch' };
    const error = await check(pod);
    if (error) return { error };
    if (pod.login === state.pod.login && pod.pod === state.pod.pod) return { checked: true };
    const ticket = randomUUID();
    pending = { ticket, raw: state.raw, pod, expires: Date.now() + 120000 };
    return { checked: true, ticket };
  };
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

function preflight(pod: Pod) {
  return [
    'set -euo pipefail',
    'echo',
    'test "$RUNPOD_POD_ID" = ' + pod.pod,
    'export RUNPOD_VOLUME_ID=' + pod.volume,
    'bytes=$(base64 -w0 /workspace/opentv/runpod-volume.sh)',
    'test "$(echo "$bytes" | base64 -d | sha256sum | cut -d" " -f1)" = c62f189a22dfbaa25c556dd06cf42e2c6e0dc35e64bd3ff7ac488b5316540d4d',
    'helper() { echo "$bytes" | base64 -d | bash -s -- "$@"; }',
    'helper --check',
    'dir=/workspace/ComfyUI/models/loras',
    'test "$(realpath "$dir")" = "$dir"',
    'test "$(findmnt -n -T "$dir" -o TARGET)" = /workspace',
  ];
}

async function runScript(pod: Pod, script: string, command: typeof ssh, signal?: AbortSignal, stream?: (chunk: string) => void) {
  const encoded = Buffer.from(script).toString('base64');
  const input = encoded.length <= 3800 ? 'echo ' + encoded :
    '(\n' + encoded.match(/.{1,3000}/g)!.map(part => 'echo ' + part).join('\n') + '\n)';
  return command(['-F', 'none', '-tt', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=12', '-i', pod.identity, pod.login + '@ssh.runpod.io'],
    input + ' | base64 -d | bash; exit $?\n', signal, stream);
}

async function models(pod: Pod, request: typeof fetch, signal?: AbortSignal) {
  const res = await request('https://' + pod.pod + '-8188.proxy.runpod.net/object_info/LoraLoaderModelOnly',
    { redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
  const names = res.ok && (await res.json()).LoraLoaderModelOnly.input.required.lora_name[0];
  return names;
}

export async function checkConnection(pod: Pod, command = ssh, request = fetch) {
  const marker = randomUUID();
  const script = ['(', ...preflight(pod), ')', 'if [ $? -eq 0 ]; then echo ' + marker + '; fi'].join('\n');
  try {
    const output = await runScript(pod, script, command, AbortSignal.timeout(30000));
    if (!output.replaceAll('\r', '').split('\n').includes(marker)) return 'mount';
  } catch {
    return 'ssh';
  }
  try {
    if (!Array.isArray(await models(pod, request))) return 'comfy';
  } catch {
    return 'comfy';
  }
}

export async function verifyWeight(pod: Pod, file: LoraFile, command = ssh, request = fetch, installed?: string, signal?: AbortSignal,
  report?: (state: LoraTransfer) => void, alias = false) {
  const local = file.revision === 'local';
  const basename = file.path.split('/').at(-1)!;
  const name = installed ?? basename;
  if (file.path.split('/').some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f\x7f]/.test(part)) ||
      (local && file.path !== name) || (name !== basename && name !== hashedName(file)) ||
      (alias && (local || name !== hashedName(file) || !safeName.test(basename)))) throw Error('Invalid weight path');
  if (!safeName.test(name) || isTurbo(name) || !file.compatible || !digest.test(file.sha256) ||
      !Number.isSafeInteger(file.size) || file.size < 1 ||
      (!local && !/^[a-f0-9]{40}$/.test(file.revision))) throw Error('Invalid weight');
  if (isTurbo(basename)) throw Error('Turbo is already applied');
  const expected = alias ? basename : name;
  const url = 'https://huggingface.co/Sentinel7/h3/resolve/' + file.revision + '/' + encodedPath(file.path);
  const marker = randomUUID();
  const monitor = report && !local && !installed;
  const script = [
    ...preflight(pod),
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
    "name='" + name + "'",
    'path="$dir/$name"',
    'check() {',
    '  test -f "$1" && test ! -L "$1" || return 1',
    '  test "$(findmnt -n -T "$1" -o TARGET)" = /workspace',
    '  test "$(stat -c %s "$1")" = ' + file.size,
    '  echo "' + file.sha256 + '  $1" | sha256sum -c -',
    '}',
    ...(installed && !alias ? [] : [
      ...(report ? ['echo "' + marker + ' checking"'] : []),
      "target='" + expected + "'",
      'for entry in "$dir"/*; do',
      '  base=${entry##*/}',
      '  if [[ "${base,,}" == "${target,,}" && "$base" != "$target" ]]; then exit 1; fi',
      'done',
    ]),
    'test ! -L "$path"',
    ...(local || installed ? [] : ['test -e "$path" || helper \'' + url + "' " + file.sha256 + ' "$path"']),
    ...(report ? ['echo "' + marker + ' checking"'] : []),
    'check "$path"',
    ...(alias ? [
      'name="$target"',
      'dest="$dir/$name"',
      'test ! -L "$dest"',
      'test -e "$dest" || ln -T -- "$path" "$dest"',
      'check "$dest"',
    ] : []),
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
  const out = await runScript(pod, script, command, signal, report && stream);
  const lines = out.replaceAll('\r', '').split('\n');
  const verified = lines[lines.indexOf(marker) - 1];
  if (verified !== expected) throw Error('Weight verification failed');
  report?.({ phase: 'registering' });
  const names = await models(pod, request, signal);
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
