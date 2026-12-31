import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchDetachedNode, runCommand } from '../child-processes.ts';
import { legacyBinding } from './catalog.ts';
import { ComputeError } from './runpod-client.ts';
import { saveJson } from './settings.ts';

export function configDirectory(env: NodeJS.ProcessEnv, home = homedir()) {
  const windows = env.HOMEDRIVE && env.HOMEPATH && join(env.HOMEDRIVE + env.HOMEPATH, '.opentv');
  const dirs = [env.OPENTV_DOT_DIR, join(home, '.opentv'), windows, 'C:/Users/KCadmin/.opentv', env.OPENTV_HOME];
  const dir = dirs.find(path => path && existsSync(join(path, 'config.json')));
  if (!dir) throw new ComputeError('Missing config.json. Check OPENTV_DOT_DIR');
  return dir;
}

type Probe = () => Promise<{ origin?: string; active?: number } | null>;

async function listener(launcher: string) {
  const command = [
    "$ErrorActionPreference='Stop'",
    '$tcp = Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 8199 | Select-Object -First 1',
    'if ($tcp) { Get-CimInstance Win32_Process -Filter ("ProcessId=" + $tcp.OwningProcess) |',
    'Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress }',
  ].join('\n');
  const { stdout } = await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { timeout: 15000 }).catch(error => {
      if ('code' in error) throw error;
      throw new ComputeError('PowerShell listener check timed out');
    });
  if (!stdout.trim()) return;
  const owner = JSON.parse(stdout);
  const commandLine = owner.CommandLine?.replaceAll('/', '\\').toLowerCase();
  if (owner.Name?.toLowerCase() !== 'node.exe' || !Number.isInteger(owner.ProcessId)
    || !commandLine?.includes(launcher.toLowerCase())) {
    throw new ComputeError('Port 8199 is occupied by an unrecognized process');
  }
  return owner.ProcessId as number;
}

async function restart(args: string[], cwd: string, probe: Probe, origin: string) {
  const pid = await listener(args[0]);
  if (pid) {
    const current = await probe();
    if (current?.active !== 0) throw new ComputeError('8199 is rendering or its activity cannot be verified');
    if (current.origin === origin) return;
    process.kill(pid);
    await delay(600);
  }
  await launchDetachedNode(args, cwd);
  for (let i = 0; i < 30; i++) {
    await delay(500);
    if ((await probe())?.origin === origin) return;
  }
  throw new ComputeError('8199 startup timed out or returned the wrong origin');
}

export interface BridgeOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  configDir?: string;
  restart?: typeof restart;
}

export async function connectBridge(options: BridgeOptions, pod: string, origin: string, volume: string,
  login: string | undefined, probe: Probe) {
  const env = options.env ?? {};
  const dir = configDirectory(env, options.home);
  const configPath = join(dir, 'config.json');
  const cwd = env.OPENTV_BRIDGE_DIR || 'E:/OpenTV-Exports/mixed-dec24';
  const launcher = join(cwd, 'launch-int8.mjs');
  const workflow = join(cwd, '..', 'ref2va', 'workflow-original-int8.json');
  if (!existsSync(launcher)) throw new ComputeError('Missing launch-int8.mjs');
  if (!existsSync(workflow)) throw new ComputeError('Missing workflow-original-int8.json');
  const current = await probe();
  if (current && current.active !== 0) throw new ComputeError('8199 is rendering or its activity cannot be verified');
  const config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const provider = config.providers?.find((p: { id: string }) => p.id === 'local-minimax-h3');
  if (!provider?.enabled) throw new ComputeError('Enable local-minimax-h3 in config.json');
  const binding = legacyBinding(dir);
  provider.baseUrl = origin;
  provider.updatedAt = new Date().toISOString();
  saveJson(configPath, config);
  saveJson(join(dir, 'lora-runpod.json'), { ...binding, pod, volume, ...(login ? { login } : {}) });
  await (options.restart ?? restart)([launcher, workflow, configPath], cwd, probe, origin);
}
