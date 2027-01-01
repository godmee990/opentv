import { setTimeout as delay } from 'node:timers/promises';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { ComputeStatus, Phase, Pod, StoredCompute } from '../../shared/v2/runpod.ts';
import { connectBridge, type BridgeOptions } from './runpod-bridge.ts';
import { memberRequest } from './auth-gate.ts';
import { teamStatus } from './runpod-team.ts';
import { syncCatalog } from './catalog.ts';
import { labStore } from './lab-store.ts';
import { bridgeUrl, discover } from './h3-render.ts';
import { publicCompute, settingsStore } from './settings.ts';
import { lockShutdown, persist, renderingNow, runtime, touchRunPodActivity } from './runpod-activity.ts';
import { ComputeError, runPodClient } from './runpod-client.ts';

interface Options extends BridgeOptions {
  now?: () => number;
  pollMs?: number;
  timeoutMs?: number;
  switcher?: (pod: Pod, volume: string) => Promise<void>;
}

export const healthTimeoutMs = 18_000;

export function computeReason(error: unknown) {
  // Only expose controlled diagnostics. Subprocess output and response bodies may contain credentials.
  if (error instanceof ComputeError) {
    const detail = error.message.split(/authorization|bearer|token|api[_ -]?key\s*[=:]|password|secret|https?:|[\r\n]/i)[0];
    return detail.trim().slice(0, 180) || 'Request rejected';
  }
  if (error instanceof SyntaxError) return 'Invalid JSON';
  if (error instanceof z.ZodError) return 'Invalid settings or response format';
  if (error instanceof Error) {
    const code = String('code' in error ? error.code : '');
    if (/^(ENOENT|EACCES|EPERM|EBUSY|EADDRINUSE|ENOSPC|ECONNREFUSED|ETIMEDOUT|ENOTFOUND)$/.test(code)) return code;
    if (error.name === 'TimeoutError') return 'Request timed out';
    if ('stderr' in error && 'code' in error && typeof error.code === 'number') return 'PowerShell listener check failed (exit ' + Number(code) + ')';
    if (error instanceof TypeError && 'cause' in error) return 'Network request failed';
    const detail = error.message.split(/authorization|bearer|token|api[_ -]?key|password|secret|https?:|[\r\n]/i)[0];
    const known = detail.match(/\b(ENOENT|EACCES|EPERM|ECONNREFUSED|ETIMEDOUT|HTTP \d{3}|permission denied|missing config\.json|bridge unavailable|origin mismatch|LoRA discovery failed)\b/i);
    if (known) return known[0];
  }
  return 'Unexpected runtime error';
}

function proxy(id: string) {
  if (!/^[a-z0-9]+$/i.test(id)) throw new ComputeError('Invalid pod ID');
  return 'https://' + id + '-8188.proxy.runpod.net';
}

const command = z.object({
  hourlyUsd: z.number().positive().optional(), dryRun: z.boolean().optional(), confirmed: z.boolean().optional(), gpuTypeId: z.string().optional(),
  preview: z.object({}).passthrough().optional(), terminatePod: z.boolean().optional(), force: z.boolean().optional(),
});
async function body(c: Context) {
  const raw = await c.req.text();
  return command.parse(raw ? JSON.parse(raw) : {});
}

export function runPodManager(dir: string, send: typeof fetch, options: Options = {}) {
  const api = new Hono();
  const settings = settingsStore(dir);
  const now = options.now ?? Date.now;
  const events: ComputeStatus['events'] = [];
  let job: ComputeStatus['job'];
  let started = 0;
  let task: AbortController | undefined;
  let cleanup = false;
  let shutting = false;
  let timer: NodeJS.Timeout | undefined;
  const prefs = () => settings.read().runpodAuto;
  const touch = () => touchRunPodActivity(dir, now());
  function log(message: string, phase?: Phase) {
    events.unshift({ at: now(), message, phase });
    events.splice(30);
  }
  function step(phase: Phase, message: string) {
    job = { phase, message, elapsedSeconds: Math.floor((now() - started) / 1000) };
    log(message, phase);
  }
  function bind(pod: Pod) {
    persist(dir, { ...runtime(dir), activePodId: pod.id, activePodName: pod.name, activePodGpu: pod.gpu,
      activePodHourlyUsd: pod.hourlyUsd, lastActivityAt: now() });
  }
  let lastTimeout = -Infinity;
  async function probe(url: string) {
    try {
      const response = await send(url, { redirect: 'error', signal: AbortSignal.timeout(url.startsWith('https:') ? healthTimeoutMs : 4500) });
      if (response.ok) return await response.json();
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError' && now() - lastTimeout >= 60_000) {
        lastTimeout = now();
        log('Timed out checking ' + new URL(url).pathname);
      }
      return null;
    }
    return null;
  }
  const bridge = () => probe(bridgeUrl(settings.read().localH3));
  async function healthy(id: string) {
    const [stats, nodes] = await Promise.all([probe(proxy(id) + '/system_stats'),
      probe(proxy(id) + '/object_info/MiniMaxH3ReferencePack')]);
    return !!(stats && typeof stats === 'object' && nodes?.MiniMaxH3ReferencePack);
  }
  async function busy(id: string, creating = false, info = bridge()) {
    const [local, queue] = await Promise.all([info, probe(proxy(id) + '/queue')]);
    // A new, unbound pod may have no ComfyUI endpoint yet when its owner cancels.
    const unknown = !creating && (local?.active !== 0 || !Array.isArray(queue?.queue_running) || !Array.isArray(queue?.queue_pending));
    return unknown || renderingNow(dir) || local?.active > 0 || queue?.queue_running?.length > 0 ||
      queue?.queue_pending?.length > 0 ||
      labStore(dir).runs.list(" WHERE json_extract(record,'$.status') IN ('queued','running')").length > 0;
  }
  async function shutdown(id: string, action: 'stop' | 'terminate', force = false, auto = false, confirmInterrupt = false) {
    proxy(id);
    if (shutting || task) throw new ComputeError('Compute operation in progress', 409);
    shutting = true;
    try {
      if (!force && await busy(id) && !confirmInterrupt) {
        touch();
        throw new ComputeError('Render active or queues unavailable', 409);
      }
      const state = runtime(dir);
      const config = prefs();
      if (auto && (id !== state.activePodId || !config.idleShutdownEnabled || action !== config.idleShutdownAction ||
        now() - (state.lastActivityAt ?? now()) < config.idleShutdownMinutes * 60_000)) return;
      lockShutdown(dir, true);
      await runPodClient(config, send).shutdown(id, action);
      const reason = (auto ? 'Idle ' + config.idleShutdownMinutes + ' min: ' : '') + action + ' ' + id;
      if (id === state.activePodId) {
        job = undefined;
        persist(dir, {
          lastAutoShutdownAt: auto ? now() : state.lastAutoShutdownAt,
          lastAutoShutdownReason: auto ? reason : state.lastAutoShutdownReason,
        });
      }
      log(reason);
    } finally {
      lockShutdown(dir, false);
      shutting = false;
    }
  }
  async function tick() {
    if (task || shutting) return;
    const state = runtime(dir);
    if (!state.activePodId) return;
    const config = prefs();
    if (!config.idleShutdownEnabled) return;
    if (now() - (state.lastActivityAt ?? now()) >= config.idleShutdownMinutes * 60_000) {
      await shutdown(state.activePodId, config.idleShutdownAction, false, true);
    } else if (await busy(state.activePodId)) touch();
  }
  async function switchBridge(pod: Pod, config: StoredCompute) {
    const local = settings.read().localH3;
    const networkVolumeId = pod.networkVolumeId || config.networkVolumeId || local.networkVolumeId;
    const comfyUrl = proxy(pod.id);
    const sshUser = pod.sshUser?.startsWith(pod.id + '-') && /^[a-z0-9]+-[a-z0-9]{4,32}$/i.test(pod.sshUser)
      ? pod.sshUser : undefined;
    const target = { podId: pod.id, networkVolumeId, comfyUrl,
      ...(pod.machineId ? { machineId: pod.machineId } : {}),
      ...(sshUser ? { sshUser, sshHost: 'ssh.runpod.io', sshPort: 22 } : {}) };
    if (options.switcher) {
      await options.switcher(pod, networkVolumeId);
      settings.update({ localH3: target });
      return;
    }
    if (bridgeUrl(local) !== 'http://127.0.0.1:8199/api/ref2va') throw new ComputeError('Expected local bridge on port 8199');
    if (renderingNow(dir)) throw new ComputeError('Render active');
    lockShutdown(dir, true);
    try {
      await connectBridge(options, pod.id, comfyUrl, networkVolumeId, sshUser, bridge);
      const { localH3 } = settings.update({ localH3: target });
      try {
        const names = await discover(localH3, send);
        syncCatalog(dir, options.configDir ?? dir, localH3, names);
      } catch (error) {
        throw new ComputeError('LoRA sync failed: ' + computeReason(error));
      }
    } finally {
      lockShutdown(dir, false);
    }
  }
  function launch(config: StoredCompute, input: z.infer<typeof command>, adopt?: string, reconnect?: Pod) {
    if (task || shutting || (!adopt && !reconnect && runtime(dir).activePodId)) throw new ComputeError('Check active pod first', 409);
    const client = runPodClient(config, send);
    const controller = new AbortController();
    const signal = controller.signal;
    task = controller;
    cleanup = false;
    started = now();
    if (!reconnect) step('selecting_gpu', adopt ? 'Checking account pod' : 'Checking GPU availability and price');
    let created: Pod | undefined;
    async function wait<T>(check: () => Promise<T | undefined>) {
      while (now() - started < (options.timeoutMs ?? 600_000)) {
        signal.throwIfAborted();
        const result = await check();
        signal.throwIfAborted();
        if (result) return result;
        await delay(options.pollMs ?? 5000, undefined, { signal });
      }
      throw new ComputeError('Readiness timed out. Check pod billing.');
    }
    async function run() {
      let pod;
      if (reconnect) pod = reconnect;
      else if (adopt) {
        pod = (await client.account()).pods.find(p => p.id === adopt && p.status === 'RUNNING');
        if (!pod) throw new ComputeError('Pod is not running');
        signal.throwIfAborted();
      } else {
        const plan = await client.preview(input.gpuTypeId);
        signal.throwIfAborted();
        if ((input.hourlyUsd !== undefined && plan.hourlyUsd !== input.hourlyUsd) ||
            (input.preview && Object.entries(plan).some(([key, value]) => input.preview?.[key] !== value))) {
          throw new ComputeError('Quote changed. Preview again.');
        }
        step('creating_pod', 'Creating ' + plan.gpuTypeId + ' at $' + plan.hourlyUsd + '/h');
        created = await client.create(plan);
        bind(created);
        step('waiting_pod_running', 'Waiting for pod ' + created.id);
        pod = await wait(async () => (await client.account()).pods.find(p => p.id === created?.id && p.status === 'RUNNING'));
      }
      step('waiting_comfyui', 'Checking system stats and H3 reference node on ' + pod.id);
      await wait(() => healthy(pod.id));
      if (config.autoBridgeSwitch || adopt || reconnect) {
        step('switching_bridge', 'Switching 8199 and syncing LoRAs');
        await switchBridge(pod, config);
      }
      bind(pod);
      signal.throwIfAborted();
      step('ready', 'Ready: ' + pod.id);
    }
    void run().catch(async error => {
      if (signal.aborted && cleanup && created) {
        try {
          if (await busy(created.id, settings.read().localH3.podId !== created.id)) throw new ComputeError('Render active');
          lockShutdown(dir, true);
          await client.shutdown(created.id, 'terminate');
          const { lastAutoShutdownAt, lastAutoShutdownReason } = runtime(dir);
          persist(dir, { lastAutoShutdownAt, lastAutoShutdownReason });
          log('Terminated ' + created.id);
        } catch {
          step('failed', 'Cleanup failed. Check pod billing.');
          return;
        } finally {
          lockShutdown(dir, false);
        }
      }
      if (signal.aborted) step('cancelled', 'Cancelled. Check active pods.');
      else {
        const failedPhase = job?.phase;
        const diagnostic = computeReason(error);
        const detail = config.apiKey ? diagnostic.replaceAll(config.apiKey, '[redacted]') : diagnostic;
        const prefix = failedPhase === 'switching_bridge'
          ? 'Pod ready and billing. Local 8199 connection failed. Retry reconnect: ' : failedPhase + ': ';
        step('failed', prefix + detail);
        if (job) Object.assign(job, { failedPhase, reason: detail });
      }
    }).finally(() => { task = undefined; });
  }
  async function status(): Promise<ComputeStatus> {
    const id = runtime(dir).activePodId;
    const local = bridge();
    const [info, comfyOnline, occupied] = await Promise.all([local, id ? healthy(id) : false, id ? busy(id, false, local) : false]);
    const state = runtime(dir);
    const config = prefs();
    const idleSeconds = Math.max(0, Math.floor((now() - (state.lastActivityAt ?? now())) / 1000));
    const bridgeOnline = !!info && (!state.activePodId || info.origin === proxy(state.activePodId));
    return { ...state, settings: publicCompute(config), events, bridgeOnline, busy: occupied,
      comfyOnline: state.activePodId === id && comfyOnline, idleSeconds,
      remainingIdleSeconds: Math.max(0, config.idleShutdownMinutes * 60 - idleSeconds),
      job: task && job ? { ...job, elapsedSeconds: Math.floor((now() - started) / 1000) } : job };
  }
  async function getStatus({ teamView = false } = {}) {
    const current = await status();
    return teamView ? teamStatus(current) : current;
  }
  async function previewProvision() {
    const config = prefs();
    if (!config.apiKey) throw new ComputeError('Configure a RunPod API key first');
    return runPodClient(config, send).offer();
  }
  async function provision(input: z.infer<typeof command> & { confirmed: true }) {
    if (!input.confirmed) throw new ComputeError('Confirmation required');
    if (runtime(dir).activePodId) {
      const current = await status();
      if (current.activePodId && current.comfyOnline && current.bridgeOnline) {
        return { alreadyReady: true, podId: current.activePodId };
      }
    }
    launch(prefs(), input);
    return { job };
  }
  async function terminate({ confirmed, podId = runtime(dir).activePodId, force = false }:
    { confirmed: true; podId?: string; force?: boolean }) {
    if (!confirmed) throw new ComputeError('Confirmation required');
    if (podId !== runtime(dir).activePodId) throw new ComputeError('Active pod changed', 409);
    if (!podId) return { alreadyStopped: true };
    await shutdown(podId, 'terminate', false, false, force);
    return { terminatedPodId: podId };
  }
  async function reconnect(checkOnline = true) {
    const state = runtime(dir);
    if (!state.activePodId) throw new ComputeError('No active pod', 409);
    proxy(state.activePodId);
    if (checkOnline) {
      const current = await status();
      if (current.activePodId !== state.activePodId || !current.comfyOnline || current.bridgeOnline) {
        throw new ComputeError('Reconnect requires an online pod and disconnected bridge', 409);
      }
    }
    const local = settings.read().localH3;
    launch(prefs(), {}, undefined, { id: state.activePodId, name: state.activePodName ?? '',
      networkVolumeId: local.podId === state.activePodId ? local.networkVolumeId : undefined,
      gpu: state.activePodGpu ?? '', hourlyUsd: state.activePodHourlyUsd ?? 0, status: 'RUNNING' });
    return { job };
  }
  api.onError((error, c) => {
    if (error instanceof ComputeError) return c.json({ error: computeReason(error) }, error.status);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: 'Invalid RunPod input' }, 400);
    return c.json({ error: 'RunPod: ' + computeReason(error) }, 502);
  });
  api.get('/status', async c => c.json(await getStatus({ teamView: memberRequest() })));
  api.get('/offers', async c => c.json(await previewProvision()));
  api.get('/settings', c => c.json(publicCompute(prefs())));
  api.put('/settings', async c => c.json(settings.update({ runpodAuto: await c.req.json() }).runpodAuto));
  api.post('/catalog', async c => c.json(await runPodClient(prefs(), send).catalog()));
  api.post('/provision', async c => {
    const input = await body(c);
    if (input.dryRun) {
      if (memberRequest()) throw new ComputeError('Use the team GPU offers endpoint');
      return c.json(await runPodClient(prefs(), send).preview(input.gpuTypeId));
    }
    if (!input.confirmed) throw new ComputeError('Confirmation required');
    const { confirmed, gpuTypeId, hourlyUsd } = input;
    const result = await provision(memberRequest() ? { confirmed, gpuTypeId, hourlyUsd } : { ...input, confirmed });
    return c.json(result, 202);
  });
  api.post('/touch', c => {
    if (!runtime(dir).activePodId) throw new ComputeError('No active pod', 409);
    touch();
    return c.json({ ok: true });
  });
  api.post('/terminate', async c => {
    const input = z.object({ podId: z.string(), confirmed: z.literal(true), confirmInterrupt: z.boolean().optional() })
      .parse(await c.req.json());
    await terminate({ confirmed: true, podId: input.podId, force: input.confirmInterrupt });
    return c.json({ ok: true });
  });
  api.post('/reconnect', async c => c.json(await reconnect(memberRequest())));
  api.post('/provision/cancel', async c => {
    const input = await body(c);
    if (!task) throw new ComputeError('No active provision', 409);
    cleanup = !!input.terminatePod;
    task.abort();
    return c.json({ ok: true });
  });
  api.post('/pods/:id/adopt', c => {
    const id = c.req.param('id');
    proxy(id);
    launch(prefs(), {}, id);
    return c.json({ job }, 202);
  });
  api.post('/pods/:id/stop', async c => {
    await shutdown(c.req.param('id'), 'stop', (await body(c)).force);
    return c.json({ ok: true });
  });
  api.delete('/pods/:id', async c => {
    await shutdown(c.req.param('id'), 'terminate', (await body(c)).force);
    return c.json({ ok: true });
  });
  api.post('/idle/reset', c => {
    touch();
    return c.json({ ok: true });
  });
  return { api, status, tick, getStatus, previewProvision, provision, terminate, reconnect,
    start() {
      timer ??= setInterval(() => void tick().catch(error => log('Idle check: ' + computeReason(error))), 60_000).unref();
    },
    close() {
      clearInterval(timer);
      task?.abort();
    },
  };
}

export type RunPodService = Pick<ReturnType<typeof runPodManager>,
  'getStatus' | 'previewProvision' | 'provision' | 'terminate' | 'reconnect'>;
