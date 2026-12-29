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
  return { status, fileName: item.originalFileName ?? item.fileName, totalBytes,
    percent: status === 'installed' ? 100 : 0, bytesDownloaded: status === 'installed' ? totalBytes : 0 };
}

export async function runPod(input: SshBinding, file?: Lora, report?: (bytes: number) => void, execute = ssh, remove?: string[]) {
  const target = binding.parse(input);
  const token = randomUUID();
  const script = [
    'set -euo pipefail', 'echo', 'test "$RUNPOD_POD_ID" = ' + target.podId,
    'dir=' + target.remoteLorasDir, 'test -d "$dir" && test -w "$dir" || exit 1',
    'test "$(realpath "$dir")" = "$dir"', 'test "$(findmnt -n -T "$dir" -o TARGET)" = /workspace',
    'test "$(findmnt -n -T "$dir" -o FSROOT)" = /networkvolumes/' + target.networkVolumeId,
  ];
  if (remove) {
    for (const name of remove) {
      if (!/^[\p{L}\p{N}_ +.-]+\.safetensors$/iu.test(name) || name.includes('..')) throw new LabError('Unsafe filename');
      script.push("rm -f -- \"$dir/\"'" + name + "'");
    }
  }
  if (file) {
    const name = transfer(file).fileName;
    const url = new URL(file.downloadUrl ?? '');
    if (!/^[\p{L}\p{N}_()[\] !+.-]+\.safetensors$/iu.test(name) || name.startsWith('.') ||
      url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['huggingface.co', 'civitai.com', 'www.civitai.com'].includes(url.hostname) ||
      (file.sha256 && !/^[a-f0-9]{64}$/.test(file.sha256))) throw new LabError('Invalid download source');
    script.push("dest=\"$dir/\"'" + name + "'", 'test ! -L "$dest"',
      'check() {', 'test -s "$1"',
      ...(file.fileSizeBytes ? ['test "$(stat -c %s "$1")" = ' + Number(file.fileSizeBytes)] : []),
      ...(file.sha256 ? ['test "$(sha256sum "$1" | cut -d" " -f1)" = ' + file.sha256] : []),
      'python3 -c \'import sys,json; f=open(sys.argv[1],"rb"); n=int.from_bytes(f.read(8),"little"); assert 0<n<100000000; assert isinstance(json.loads(f.read(n)),dict)\' "$1"',
      '}', 'if test -e "$dest"; then check "$dest"; else', 'part=$(mktemp "$dir/.opentv.XXXXXXXX")',
      "trap 'rm -f -- \"$part\"' EXIT",
      "curl -q -fsSL --proto =https --proto-redir =https --max-time 1150 '" + url.href.replaceAll("'", '%27') + "' -o \"$part\" &",
      'pid=$!', 'while kill -0 "$pid" 2>/dev/null; do echo "' + token + ' $(stat -c %s "$part")"; sleep 1; done',
      'wait "$pid"', 'check "$part"', 'ln -T -- "$part" "$dest"', 'fi');
  }
  script.push('echo ' + token);
  let verified = false;
  try {
    await execute(target, script.join('\n'), line => {
      if (line === token) verified = true;
      if (line.startsWith(token + ' ') && /^\d+$/.test(line.slice(token.length + 1))) report?.(Number(line.slice(token.length + 1)));
    });
  } catch {
    throw new LabError('SSH connection, volume or file verification failed', 502);
  }
  if (!verified) throw new LabError('RunPod verification failed', 502);
}
