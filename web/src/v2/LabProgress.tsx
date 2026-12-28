import { useEffect, useState } from 'react';
import type { LoraRun } from '@shared/v2/lab';
import { useI18n } from '../store/useI18n';
import { lab } from '../api/lab';

function useElapsed(start: number, end?: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (end) return;
    const interval = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(interval);
  }, [end]);
  return Math.max(0, (end ?? now) - start);
}

export type Wait = { id: string; start: number; end?: number; model: string; failed?: boolean };

export function ExpansionProgress({ wait }: { wait: Wait }) {
  const t = useI18n().v2.lab;
  const [requesting, setRequesting] = useState(false);
  const elapsed = useElapsed(wait.start, wait.end);
  useEffect(() => {
    if (wait.end || requesting) return;
    const timer = setInterval(() => {
      lab.expansion(wait.id).then(value => setRequesting(value.requesting)).catch(() => clearInterval(timer));
    }, 300);
    return () => clearInterval(timer);
  }, [wait, requesting]);
  return <div className="lab-progress" data-lab="waiting" role="status">
    {wait.end ? wait.failed ? t.failed : t.done : requesting ? t.requesting + ' · ' + wait.model : t.reading}
    {' · '}{wait.end ? t.elapsed : t.waiting} {(elapsed / 1000).toFixed(1)}s
  </div>;
}

export function RenderProgress({ run, start }: { run?: LoraRun; start?: number }) {
  const t = useI18n().v2.lab;
  const stage = run?.stage ?? run?.status ?? 'submitting';
  const active = stage !== 'succeeded' && stage !== 'failed';
  const elapsed = useElapsed(run ? Date.parse(run.createdAt) : start!, active ? undefined : Date.parse(run!.createdAt) + run!.latencyMs);
  const seconds = Math.floor(elapsed / 1000);
  const clock = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
  const estimated = run?.estimated ?? active;
  return <div role="status" data-lab="progress" className="lab-progress">
    <strong>{stage === 'running' ? t.renderActive : t[stage]} · {run?.progressPercent ?? (stage === 'succeeded' ? 100 : active ? 5 : 0)}%</strong>
    {estimated && active && ' · ' + t.estimate}
    {run?.queuePosition && ' · ' + t.queue + ' ' + run.queuePosition}
    {run?.totalSteps && ' · ' + run.currentStep + '/' + run.totalSteps}
    <progress max={100} value={estimated && active ? undefined : run?.progressPercent} />
    <small>{t.elapsed} {clock} · {t.jobId} {run?.h3JobId ?? run?.runId ?? '…'}</small>
  </div>;
}
