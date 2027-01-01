import { setTimeout as delay } from 'node:timers/promises';
import { phases, type TeamStatus } from '../../shared/v2/runpod.ts';
import { computeReason, type RunPodService } from '../v2/runpod-manager.ts';
import type { OpenTvAgentTool, OpenTvToolContext } from './pi-contract.ts';
import copy from './pi-runpod-copy.json' with { type: 'json' };

export const runPodPrompt = copy.prompt.join('\n');

function snapshot(state: TeamStatus) {
  const { activePodId: podId, activePodGpu: gpu, activePodHourlyUsd: hourlyUsd,
    bridgeOnline, comfyOnline, remainingIdleSeconds, busy, job, settings } = state;
  return { podId, gpu, hourlyUsd, bridgeOnline, comfyOnline, remainingIdleSeconds, busy, job,
    apiKeyConfigured: settings.apiKeyConfigured };
}

export function runPodTools(compute: RunPodService): OpenTvAgentTool[] {
  const status = () => compute.getStatus({ teamView: true });
  const make = (action: 'status' | 'provision' | 'terminate', description: string,
    run: (ctx: OpenTvToolContext, force: boolean) => Promise<unknown>): OpenTvAgentTool => ({
    name: 'opentv_v2_runpod_' + action, description,
    readOnly: action === 'status', needsConfirm: action !== 'status',
    parameters: { type: 'object', additionalProperties: false, properties: action === 'terminate'
      ? { force: { type: 'boolean', description: 'Interrupt active renders only on explicit request.' } } : {} },
    async execute(args, ctx) {
      try {
        ctx.signal?.throwIfAborted();
        const result = await run(ctx, (args as { force?: boolean }).force === true);
        const failed = !!result && typeof result === 'object' && 'error' in result;
        return { isError: failed, content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        ctx.signal?.throwIfAborted();
        return { isError: true, content: [{ type: 'text', text: 'RunPod: ' + computeReason(error) }] };
      }
    },
  });
  return [
    make('status', 'Check RunPod GPU, billing, idle countdown, ComfyUI and local H3 bridge.', async () => snapshot(await status())),
    make('provision', 'Start the preferred RunPod GPU after confirmation or reconnect 8199.', async ctx => {
      const current = await status();
      const running = phases.some(phase => phase === current.job?.phase);
      if (!running && current.activePodId && current.comfyOnline && current.bridgeOnline) {
        return { alreadyReady: true, ...snapshot(current) };
      }
      if (!running && current.activePodId && current.comfyOnline) {
        ctx.signal?.throwIfAborted();
        await compute.reconnect();
      } else if (!running) {
        if (current.activePodId) return { error: 'RUNPOD_OFFLINE: Check the existing pod before starting another.', ...snapshot(current) };
        const { gpuTypeId, hourlyUsd, minRamGb, memoryInGb } = await compute.previewProvision();
        const approved = await ctx.confirm({ toolName: 'opentv_v2_runpod_provision', title: copy.start,
          detail: gpuTypeId + ' · $' + hourlyUsd + '/h · ' + memoryInGb + ' GB VRAM · RAM ≥ ' + minRamGb + ' GB · ' +
            (current.settings.maxHourlyPriceUsd ? '≤ $' + current.settings.maxHourlyPriceUsd + '/h' : copy.unlimited) });
        if (!approved) return { declined: true };
        ctx.signal?.throwIfAborted();
        await compute.provision({ confirmed: true, gpuTypeId, hourlyUsd });
      }
      for (;;) {
        ctx.signal?.throwIfAborted();
        const state = await status();
        if (!phases.some(phase => phase === state.job?.phase)) {
          const ready = state.job?.phase === 'ready' && state.comfyOnline && state.bridgeOnline;
          if (!ready) return { error: state.job?.reason || 'RUNPOD_OFFLINE', ...snapshot(state) };
          return { ready, ...snapshot(state) };
        }
        await delay(2000, undefined, { signal: ctx.signal });
      }
    }),
    make('terminate', 'Permanently terminate the active RunPod and stop GPU billing after confirmation.', async (ctx, force) => {
      const { activePodId: podId, activePodGpu: gpu, activePodHourlyUsd: price } = await status();
      if (!podId) return { alreadyStopped: true };
      const approved = await ctx.confirm({ toolName: 'opentv_v2_runpod_terminate', title: copy.terminate,
        detail: [podId, gpu, price == null ? undefined : '$' + price + '/h', copy.endNote,
          force && copy.interrupt].filter(Boolean).join(' · ') });
      if (!approved) return { declined: true };
      ctx.signal?.throwIfAborted();
      await compute.terminate({ confirmed: true, podId, force });
      return { terminatedPodId: podId, gpuBillingStopped: true };
    }),
  ];
}
