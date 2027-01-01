import { REPO_ROOT } from '../paths.ts';
import { getScultaStatus } from '../media/sculta.ts';
import { cancelLocalH3, getLocalH3LaunchStatus, startLocalH3 } from '../providers/h3-install.ts';
import { runLocalH3Doctor } from '../providers/local-video.ts';
import type { McpDeps } from './tools.ts';

export async function h3Status(args: Record<string, unknown>, deps: McpDeps) {
  if (deps.compute) {
    const [status, sculta] = await Promise.all([deps.compute.getStatus({ teamView: true }), getScultaStatus()]);
    const { activePodId, activePodGpu: gpu, activePodHourlyUsd: hourlyUsd,
      comfyOnline, bridgeOnline, remainingIdleSeconds, busy, job } = status;
    const ready = Boolean(comfyOnline && bridgeOnline);
    const details = [gpu, hourlyUsd == null ? undefined : `$${hourlyUsd}/h`, activePodId].filter(Boolean).join(', ');
    const summary = !comfyOnline
      ? 'RUNPOD_OFFLINE: MiniMax H3 is not running on a RunPod cloud GPU. The host PC GPU is never used. Click One-Click Launch RunPod or invoke opentv_v2_runpod_provision.'
      : !bridgeOnline
        ? `RunPod cloud GPU (${details}) and ComfyUI are online. The local 8199 bridge is offline. Reconnect it with opentv_v2_runpod_provision.`
        : `RunPod cloud GPU (${details}) and the local 8199 bridge are ready. MiniMax H3 renders on this RunPod cloud GPU, never on the host PC GPU.`;
    return { deploymentMode: 'runpod_remote_bridge', runsOnHostGpu: false, ready, activePodId, gpu, hourlyUsd,
      comfyOnline, bridgeOnline, remainingIdleSeconds, busy, job, summary, sculta };
  }
  const action = args.action;
  const cancelled = action === 'cancel' ? cancelLocalH3() : undefined;
  let startedResult: Awaited<ReturnType<typeof startLocalH3>> | undefined;
  if (action === 'start') {
    startedResult = startLocalH3(deps.providers, {
      mirror: args.mirror === 'cn' ? 'cn' : 'default',
      engine:
        args.engine === 'freevideo' || args.engine === 'comfyui' || args.engine === 'h3c' || args.engine === 'h3-ncnn'
          ? args.engine
          : 'auto',
    });
  }
  const [localH3, launch, sculta] = await Promise.all([
    runLocalH3Doctor(REPO_ROOT, { refresh: Boolean(args.refresh || action === 'start') }),
    getLocalH3LaunchStatus(),
    getScultaStatus(),
  ]);
  return {
    ...(cancelled !== undefined ? { cancelled } : {}),
    ...(startedResult ? { startResult: startedResult } : {}),
    localH3,
    launch,
    sculta,
  };
}
