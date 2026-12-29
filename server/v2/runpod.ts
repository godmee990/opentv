import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { Lora, Transfer } from '../../shared/v2/lab.ts';
import type { SshBinding } from '../../shared/v2/types.ts';
import { spawnManaged } from '../child-processes.ts';
import { LabError } from './lab-store.ts';

export const binding = z.object({
  podId: z.string().regex(/^[a-z0-9]+$/), networkVolumeId: z.literal('q3gzmbb472'),
  sshHost: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/), sshPort: z.int().min(1).max(65535),
  sshUser: z.string().regex(/^[a-zA-Z0-9_][\w-]*$/), sshKeyPath: z.string().refine(isAbsolute),
  remoteLorasDir: z.string().regex(/^\/workspace\/[\w/-]+$/),
});

function ssh(target: SshBinding, script: string, report: (line: string) => void) {
  const args = ['-F', 'none', '-tt', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=12', '-p', String(target.sshPort),
    '-i', target.sshKeyPath, target.sshUser + '@' + target.sshHost];
  const child = spawnManaged('ssh', args, { stdio: ['pipe', 'pipe', 'ignore'], timeout: 1200000 });
  return new Promise<void>((resolve, reject) => {
    let partial = '';
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdout.on('data', chunk => {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop()!.slice(-256);
      for (const line of lines) report(line.trim());
    });
    child.on('close', code => code === 0 ? resolve() : reject(new Error('SSH failed')));
    const parts = Buffer.from(script).toString('base64').match(/.{1,2800}/g)!;
    child.stdin.write('(\n' + parts.map(part => 'echo ' + part).join('\n') + '\n) | base64 -d | bash; exit $?\n');
  });
}

export function transfer(item: Lora): Transfer {
  const status = item.installStatus ?? 'not_installed';
  const totalBytes = item.fileSizeBytes ?? 0;
  return { status, fileName: item.installedFileName ?? item.originalFileName ?? item.fileName, totalBytes,
    percent: status === 'installed' ? 100 : 0, bytesDownloaded: status === 'installed' ? totalBytes : 0 };
}

export async function runPod(input: SshBinding, file?: Lora, report?: (bytes: number) => void, execute = ssh, remove?: string[]): Promise<string | void> {
  const target = binding.parse(input);
  const token = randomUUID();
  const original = file?.originalFileName ?? file?.fileName;
  const alternate = file?.sha256 ? 'h3-' + file.sha256 + '.safetensors' : undefined;
  const script = [
    'set -euo pipefail', 'echo', 'fail() { echo "' + token + ' ERR $1"; exit 1; }',
    'test "${RUNPOD_POD_ID:-}" = ' + target.podId + ' || fail pod_mismatch',
    'dir=' + target.remoteLorasDir, 'test -d "$dir" && test -w "$dir" || fail volume_mismatch',
    'test "$(realpath "$dir")" = "$dir" || fail volume_mismatch',
    'test "$(findmnt -n -T "$dir" -o TARGET)" = /workspace || fail volume_mismatch',
    'test "$(findmnt -n -T "$dir" -o FSROOT)" = /networkvolumes/' + target.networkVolumeId + ' || fail volume_mismatch',
  ];
  if (remove) {
    for (const name of remove) {
      if (!/^[\p{L}\p{N}_ +.-]+\.safetensors$/iu.test(name) || name.includes('..')) throw new LabError('Unsafe filename');
      script.push("rm -f -- \"$dir/\"'" + name + "'");
    }
  }
  if (file) {
    const name = original!;
    const url = new URL(file.downloadUrl ?? '');
    if (!/^[\p{L}\p{N}_()[\] !+.-]+\.safetensors$/iu.test(name) || name.startsWith('.') ||
      url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['huggingface.co', 'civitai.com', 'www.civitai.com'].includes(url.hostname) ||
      (file.sha256 && !/^[a-f0-9]{64}$/.test(file.sha256))) throw new LabError('Invalid download source');
    script.push("dest=\"$dir/\"'" + name + "'", 'test ! -L "$dest" || fail unsafe_file',
      'check() {', 'test -f "$1" || fail safetensors_invalid',
      ...(file.sha256 ? [
        'digest=$(sha256sum "$1" | cut -d" " -f1) || fail sha256_failed',
        'test "$digest" = ' + file.sha256 + ' || return 1',
      ] : []),
      'test -s "$1" || fail safetensors_invalid',
      ...(file.fileSizeBytes ? ['test "$(stat -c %s "$1")" = ' + Number(file.fileSizeBytes) + ' || fail size_mismatch'] : []),
      'python3 -c \'import sys,json; f=open(sys.argv[1],"rb"); n=int.from_bytes(f.read(8),"little"); assert 0<n<100000000; assert isinstance(json.loads(f.read(n)),dict)\' "$1" || fail safetensors_invalid',
      '}',
      'backup=()',
      ...(alternate ? [
        'if test -e "$dest" && ! check "$dest"; then',
        'alt="$dir/' + alternate + '"', 'test "$dest" != "$alt" || fail sha256_mismatch',
        'dest="$alt"', 'test ! -L "$dest" || fail unsafe_file',
        'if test -e "$dest" && ! check "$dest"; then backup=(--backup=numbered); fi', 'fi',
      ] : ['if test -e "$dest"; then check "$dest"; fi']),
      'if ! test -e "$dest" || (( ${#backup[@]} )); then', 'part=$(mktemp "$dir/.opentv.XXXXXXXX")',
      "trap 'rm -f -- \"$part\"' EXIT",
      "curl -q -fsSL --proto =https --proto-redir =https --max-time 1150 '" + url.href.replaceAll("'", '%27') + "' -o \"$part\" &",
      'pid=$!', 'while kill -0 "$pid" 2>/dev/null; do echo "' + token + ' $(stat -c %s "$part")"; sleep 1; done',
      'wait "$pid" || fail download_failed', 'check "$part" || fail sha256_mismatch',
      'ln -T "${backup[@]}" -- "$part" "$dest" || fail install_failed', 'fi',
      'echo "' + token + ' INSTALLED ${dest##*/}"');
  }
  script.push('echo ' + token);
  let verified = false;
  let installed: string | undefined;
  let failure: string | undefined;
  try {
    await execute(target, script.join('\n'), line => {
      if (line === token) verified = true;
      if (!line.startsWith(token + ' ')) return;
      const message = line.slice(token.length + 1);
      if (message.startsWith('INSTALLED ')) {
        const name = message.slice('INSTALLED '.length);
        if (name === original || name === alternate) installed = name;
      }
      if (message.startsWith('ERR ')) failure = /^ERR ([a-z0-9_]+)$/.exec(message)?.[1];
      if (/^\d+$/.test(message)) report?.(Number(message));
    });
  } catch {
    if (!failure) throw new LabError('SSH connection, volume or file verification failed', 502);
  }
  if (failure) throw new LabError('RunPod: ' + failure, 502);
  if (!verified || (file && !installed)) throw new LabError('RunPod verification failed', 502);
  return installed;
}
