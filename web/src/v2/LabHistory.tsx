import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { LoraRun } from '@shared/v2/lab';
import { RenderProgress } from './LabProgress';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';
import { ReviewFields, readReview } from './LabLibrary';

export function LabHistory({ runs, reuse, openTrace, update, deleteRun, fail }: {
  runs: LoraRun[]; reuse: (run: LoraRun, draftOnly: boolean) => void; openTrace: (id: string) => void;
  deleteRun: (id: string) => void;
  update: (run: LoraRun) => void; fail: (error: Error) => void;
}) {
  const t = useI18n().v2;
  const [saved, setSaved] = useState('');
  return <section className="lab-panel">
    <h2>{t.lab.history} · {runs.length}</h2>
    {!runs.length && <p>{t.lab.empty}</p>}
    {runs.map((run, i) => <details key={run.runId} open={i === 0 || run.status === 'running' || run.status === 'queued'}>
      <summary>{new Date(run.createdAt).toLocaleString()} · {t.lab[run.status]} · {run.loraStrength}
        {run.rating && ' · ' + t.lab[run.rating]}</summary>
      {['queued', 'running'].includes(run.status) && <RenderProgress run={run} />}
      {run.outputVideoUrl && <video controls preload="metadata" src={lab.video(run.outputVideoUrl)} />}
      {run.error && <p role="alert">{run.error}</p>}
      <p>{run.width} × {run.height} · {run.durationSec}s · {t.seed} {run.seed} · {run.latencyMs} ms · {run.modelUsed}</p>
      <div className="v2-actions">
        <Button variant="secondary" onClick={() => reuse(run, true)}>{t.lab.reuseDraft}</Button>
        <Button data-lab="reuse" onClick={() => reuse(run, false)}>{t.lab.reuse}</Button>
        <Button variant="ghost" data-lab="delete-run" disabled={run.status === 'running' || run.status === 'queued'}
          onClick={() => {
            if (!window.confirm(t.lab.confirmRun)) return;
            if (saved === run.runId) setSaved('');
            deleteRun(run.runId);
          }}>{t.lab.remove}</Button>
        {run.llmTraceId && <Button data-lab="run-trace" variant="ghost" onClick={() => openTrace(run.llmTraceId!)}>
          {t.logs} · {run.llmTraceId}
        </Button>}
      </div>
      <details><summary>{t.params}</summary><pre>{JSON.stringify({
        ...run, assetManifestJson: JSON.parse(run.assetManifestJson), h3PayloadSummaryJson: JSON.parse(run.h3PayloadSummaryJson),
      }, null, 2)}</pre></details>
      {run.status !== 'running' && run.status !== 'queued' && <form className="v2-fields" onSubmit={event => {
        event.preventDefault();
        lab.review(run.runId, readReview(new FormData(event.currentTarget))).then(item => {
          update(item);
          setSaved(item.runId);
        }).catch(fail);
      }} onChange={() => setSaved('')}>
        <ReviewFields item={run} />
        <Button type="submit">{saved === run.runId ? t.saved : t.lab.save}</Button>
      </form>}
    </details>)}
  </section>;
}
