import { useEffect, useState } from 'react';
import { itemProgress, type BatchItem } from '@shared/v2/batch-eval';
import { useI18n } from '../store/useI18n';

function Elapsed({ start, waiting }: { start: string; waiting: boolean }) {
  const t = useI18n().v2.lab;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, now - Date.parse(start)) / 1000;
  const clock = [Math.floor(elapsed / 60), Math.floor(elapsed % 60)].map(n => String(n).padStart(2, '0')).join(':');
  return <small>{waiting ? t.waiting + ' ' + elapsed.toFixed(1) + 's' : t.elapsed + ' ' + clock}</small>;
}

export function Progress({ label, percent, status, start, detail, waiting = false }: {
  label: string; percent: number; status: string; start?: string; detail?: string; waiting?: boolean;
}) {
  const value = status === 'skipped' || (status === 'failed' && percent === 100) ? label : label + ' · ' + percent + '%';
  return <span className="eval-progress" data-state={status} data-active={!!start}>
    <strong>{value}</strong>
    {detail && <small>{detail}</small>}
    {start && <Elapsed key={start} start={start} waiting={waiting} />}
    <progress max={100} value={percent} aria-label={label} aria-valuetext={value} />
  </span>;
}

export function ItemProgress({ item, model }: { item: BatchItem; model: string }) {
  const { batch, lab } = useI18n().v2;
  const { status, run, downloadPercent } = item;
  const preparing = status === 'preparing';
  const active = preparing || status === 'installing' || status === 'rendering';
  const stage = run?.stage ?? 'submitting';
  let detail;
  if (preparing) detail = model;
  if (status === 'installing' && downloadPercent != null) detail = lab.downloading + ' ' + downloadPercent + '%';
  if (status === 'rendering') {
    detail = stage === 'succeeded' ? batch.frames : stage === 'running' ? lab.renderActive : lab[stage];
    if (run?.totalSteps) detail += ' · ' + run.currentStep + '/' + run.totalSteps;
  }
  return <Progress label={preparing ? batch.generating : batch.states[status]} status={status}
    percent={itemProgress(item)} detail={detail} start={active ? run?.createdAt ?? item.updatedAt : undefined} waiting={preparing} />;
}
