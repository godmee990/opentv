import { useEffect, useEffectEvent, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { pipelineModes, type JobStatus, type LoraQualityMetrics } from '@shared/v2/lora-quality';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';

const tags = { ref2va: 'Ref2VA', h3_general: 'H3', fl2v_i2v: 'FL2VA/I2V', both: 'Ref2VA+FL2VA', incompatible: '×' };
export function qualityLabel(q?: LoraQualityMetrics) {
  return q ? '[' + q.qualityTier + '] ' + tags[q.pipelineFit] : '';
}

export function useJob(status: () => Promise<JobStatus>, done: () => Promise<void>, fail: (error: Error) => void) {
  const [job, setJob] = useState<JobStatus>();
  const finish = useEffectEvent(done);
  const report = useEffectEvent(fail);
  useEffect(() => {
    if (job && job.status !== 'running') return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const next = await status();
        if (!active) return;
        setJob(next);
        if (job && next.status !== 'running') await finish();
      } catch (error) {
        if (active) {
          setJob({ status: 'failed', total: 0, processed: 0, failed: 0, succeeded: 0 });
          report(error as Error);
        }
      }
    }, job ? 1000 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [job, status]);
  async function start(work: () => Promise<JobStatus>) {
    try {
      const next = await work();
      setJob(next);
      if (next.status !== 'running') await done();
    } catch (error) {
      fail(error as Error);
    }
  }
  const progress = job && job.status !== 'idle' && <span role="status">
    <progress max={job.total || 1} value={job.processed} /> {job.processed} / {job.total} {job.error}
  </span>;
  return { start, progress, running: job?.status === 'running', traceId: job?.traceId };
}

export function QualityDetail({ id, q, reload, fail }: {
  id: string; q: LoraQualityMetrics; reload: () => Promise<void>; fail: (e: Error) => void;
}) {
  const t = useI18n().v2.lab;
  const [savingFit, setSavingFit] = useState(false);
  async function set(key?: 'trustedAuthors' | 'blockedAuthors') {
    const prefs = await lab.authors();
    const other = (name: string) => name.toLowerCase() !== q.author.toLowerCase();
    prefs.trustedAuthors = prefs.trustedAuthors.filter(other);
    prefs.blockedAuthors = prefs.blockedAuthors.filter(other);
    if (key) prefs[key].push(q.author);
    await lab.setAuthors(prefs);
    await reload();
  }
  return <section className="lab-quality">
    <strong>{qualityLabel(q)} · {t.breakdown} {q.qualityScore}/100</strong>
    <label>{t.fit} <select name="pipelineFitOverride" disabled={savingFit || q.pipelineFit === 'incompatible'}
      value={q.pipelineFitOverride ?? ''} onChange={e => {
        const fit = pipelineModes.find(mode => mode === e.target.value) ?? null;
        setSavingFit(true);
        lab.setFit(id, fit).then(reload).catch(fail).finally(() => setSavingFit(false));
      }}>
      <option value="">{t.automaticFit}</option>
      <option value="ref2va">{tags.ref2va}</option>
      <option value="fl2v_i2v">{tags.fl2v_i2v}</option>
      <option value="both">{t.both} · {tags.both}</option>
      <option value="h3_general">{t.general}</option>
    </select></label>
    <div>{t.fit} {q.breakdown.fitScore}/35 · {t.completeness} {q.breakdown.completenessScore}/25</div>
    <div>Civitai {q.breakdown.communityScore}/25 · {t.downloads} {q.downloadCount ?? '—'} · {t.likes} {q.thumbsUpCount ?? '—'}</div>
    {q.author && <div className="v2-actions">{q.author} · {q.breakdown.authorScore}/15
      <Button variant="secondary" onClick={() => set('trustedAuthors').catch(fail)}>{t.trust}</Button>
      <Button variant="secondary" onClick={() => set('blockedAuthors').catch(fail)}>{t.block}</Button>
      <Button variant="ghost" onClick={() => set().catch(fail)}>{t.neutral}</Button>
    </div>}
  </section>;
}
