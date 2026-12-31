import type { ComputeStatus, TeamStatus } from '../../shared/v2/runpod.ts';

export function teamStatus(status: ComputeStatus): TeamStatus {
  const { activePodId, activePodName, activePodGpu, activePodHourlyUsd, comfyOnline, bridgeOnline, busy,
    idleSeconds, remainingIdleSeconds, job, events, settings } = status;
  const { apiKeyConfigured, idleShutdownEnabled, idleShutdownMinutes, maxHourlyPriceUsd } = settings;
  return {
    activePodId, activePodName, activePodGpu, activePodHourlyUsd, comfyOnline, bridgeOnline, busy,
    idleSeconds, remainingIdleSeconds,
    settings: { apiKeyConfigured, idleShutdownEnabled, idleShutdownMinutes, maxHourlyPriceUsd },
    job: job && { phase: job.phase, failedPhase: job.failedPhase, elapsedSeconds: job.elapsedSeconds,
      reason: job.reason, message: job.reason || job.phase },
    events: events.filter(event => event.phase).map(({ at, phase }) => ({ at, phase, message: phase! })),
  };
}
