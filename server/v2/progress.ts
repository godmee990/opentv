import type { LoraRun, Stage } from '../../shared/v2/lab.ts';

const stages = {
  submitting: [5, 'Submitting to H3'], queued: [15, 'Queued'], running: [45, 'ComfyUI rendering'],
  downloading: [95, 'Downloading video'], succeeded: [100, 'Completed'], failed: [0, 'Failed'],
} as const;

export function stage(run: LoraRun, name: Stage) {
  run.stage = name;
  [run.progressPercent, run.stageLabel] = stages[name];
  run.estimated = name !== 'succeeded' && name !== 'failed';
  run.queuePosition = undefined;
  run.currentStep = undefined;
  run.totalSteps = undefined;
}

export function timing(run: LoraRun) {
  if (!run.stage) stage(run, run.status);
  run.elapsedMs = ['running', 'queued'].includes(run.status) ? Date.now() - Date.parse(run.createdAt) : run.latencyMs;
  return run;
}

export async function rendering(run: LoraRun, data: Record<string, unknown>, origin: string, send: typeof fetch) {
  stage(run, 'running');
  run.status = 'running';
  const step = Number(data.currentStep ?? data.current_step ?? data.step);
  const total = Number(data.totalSteps ?? data.total_steps ?? data.steps);
  if (Number.isFinite(step) && step >= 0 && Number.isFinite(total) && total > 0 && step <= total) {
    run.currentStep = step;
    run.totalSteps = total;
    run.progressPercent = Math.round(step * 100 / total);
    run.estimated = false;
    return;
  }
  if (typeof data.progressPercent === 'number' && data.progressPercent >= 0 && data.progressPercent <= 100) {
    run.progressPercent = data.progressPercent;
    run.estimated = false;
    return;
  }
  let position = Number(data.queuePosition);
  if (!Number.isInteger(position) || position < 1) {
    try {
      const res = await send(origin + '/queue', { redirect: 'error', signal: AbortSignal.timeout(3000) });
      const queue = res.ok && (await res.json()).queue_pending;
      if (Array.isArray(queue)) position = queue.findIndex(entry => entry?.[1] === run.h3JobId) + 1;
    } catch {
      return stage(run, 'running');
    }
  }
  if (position > 0) {
    stage(run, 'queued');
    run.status = 'queued';
    run.queuePosition = position;
  }
}
