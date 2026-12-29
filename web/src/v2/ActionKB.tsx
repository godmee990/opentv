import { BatchButton } from './BatchButton';
import { qualityLabel, useJob } from './LoraQuality';
import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { matchesAction, type ActionPose, type ActionProgress } from '@shared/v2/actions';
import type { Lora } from '@shared/v2/lab';
import { useI18n } from '../store/useI18n';
import { actions } from '../api/actions';
import { lab } from '../api/lab';
import actionCss from './actions.css?inline';

const filters = ['all', 'bound', 'unbound', 'pending'] as const;
const count = (poses: ActionPose[]) => poses.reduce((n, p) => n + p.bindings.length, 0);

export function ActionKB({ openTrace, openLab, model }: {
  model: string;
  openTrace: (id: string) => void;
  openLab: (assetId: string, lora?: Lora) => void;
}) {
  const t = useI18n().v2;
  const copy = t.actions;
  const [poses, setPoses] = useState<ActionPose[]>([]);
  const [loras, setLoras] = useState<Lora[]>([]);
  const [progress, setProgress] = useState<ActionProgress>();
  const [category, setCategory] = useState('');
  const [filter, setFilter] = useState<typeof filters[number]>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [zoom, setZoom] = useState('');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [working, setBusy] = useState(false);
  const [gaps, setGaps] = useState<ActionPose[]>();
  const job = useJob(actions.status, async () => {
    setPoses(await actions.list());
    if (gaps) setGaps(await actions.gaps());
  }, e => setError(e.message));
  const busy = working || job.running;
  const [saved, setSaved] = useState('');
  const running = progress?.running;
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const state = await actions.progress();
      if (!active) return;
      setProgress(state);
      if (state.running) timer = setTimeout(() => poll().catch(e => setError(e.message)), 750);
      else setPoses(await actions.list());
    }
    poll().catch(e => setError(e.message));
    return () => { active = false; clearTimeout(timer); };
  }, [running]);
  useEffect(() => { lab.loras().then(setLoras).catch(e => setError(e.message)); }, []);
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setSaved('');
    setError('');
    try {
      await work();
      setPoses(await actions.list());
    } catch (err) {
      setError(err instanceof Error ? err.message : t.fail);
    } finally {
      setBusy(false);
    }
  }
  const start = (task: 'crawl' | 'enrich' | 'stop', id?: string) =>
    run(async () => setProgress(await actions.start(task, id)));
  const groups = new Map(poses.map(p => [p.categoryZh, poses.filter(item => item.categoryZh === p.categoryZh)]));
  const visible = poses.filter(p => (!category || category === p.categoryZh) && matchesAction(p, query) &&
    (filter === 'all' || (filter === 'pending' ? p.visionStatus !== 'enriched' && !p.manualOverride
      : Boolean(p.bindings.length) === (filter === 'bound'))));
  const pose = visible.find(p => p.poseId === selected) ?? visible[0];
  const images = poses.flatMap(p => p.images);
  const pending = poses.filter(p => p.visionStatus !== 'enriched' && !p.manualOverride).length;
  const trace = (id: string) => <Button variant="secondary" onClick={() => openTrace(id)}>{id}</Button>;
  return <section className="action-kb">
    <style>{actionCss}</style>
    <div className="v2-actions">
      <Button disabled={busy || !!running} onClick={() => start('crawl')}>{copy.crawl}</Button>
      <BatchButton kind="enrich" model={model} count={pending} title={copy.enrich}
        disabled={busy || !!running} run={() => start('enrich')} />
      <Button variant="secondary" disabled={busy || !!running || !poses.length} onClick={() => run(actions.match)}>{copy.match}</Button>
      <BatchButton kind="rerank" model={model} count={poses.length} title={copy.rerank}
        disabled={busy || !!running} run={() => job.start(() => actions.rerank())} />
      <Button variant="secondary" onClick={() => gaps ? setGaps(undefined) : actions.gaps().then(setGaps).catch(e => setError(e.message))}>
        {copy.gaps}</Button>
      {job.progress}{job.traceId && trace(job.traceId)}
      {running && <Button disabled={progress.stopped} onClick={() => start('stop')}>{copy.stop}</Button>}
    </div>
    {gaps && <section className="kb-select">
      <strong>{copy.gaps} · {gaps.length}</strong>
      {gaps.map(p => <div key={p.poseId}>{p.nameZh} · {p.englishTitle} · {p[copy.gap]} <b>{p.suggestedSearchTerms?.join(', ')}</b></div>)}
    </section>}
    <div className="v2-actions" role="status">
      {running && <><progress max={progress.total || 1} value={progress.completed} />{progress.completed} / {progress.total}</>}
      <span>{copy.images} {images.filter(i => i.downloadStatus === 'downloaded').length} / {images.length}</span>
      <span>{copy.bound} {poses.filter(p => p.bindings.length).length} / {poses.length}</span>
      <span>{copy.bindings} {count(poses)}</span><small>{copy.notice}</small>
    </div>
    {(error || progress?.error) && <div role="alert" className="v2-fail">{error || progress?.error}
      {progress?.traceId && trace(progress.traceId)}</div>}
    <div className="v2-actions v2-fields">
      <input type="search" value={query} placeholder={copy.search} onChange={e => setQuery(e.target.value)} />
      {filters.map(f => <Button key={f} variant={filter === f ? 'primary' : 'secondary'}
        onClick={() => setFilter(f)}>{copy[f]}</Button>)}
    </div>
    <div className="kb-columns">
      <nav>
        <Button className="kb-option" aria-pressed={!category} onClick={() => setCategory('')}>{copy.all} · {poses.length}</Button>
        {[...groups].map(([name, items]) => <Button className="kb-option" key={name} data-category={name}
          aria-pressed={name === category} onClick={() => setCategory(name)}>
          {name} · {items[0].englishCategory}<small>{items.length} {copy.poses} · {count(items)} {copy.bindings}</small>
        </Button>)}
      </nav>
      <nav>
        {visible.map(p => <Button className="kb-option" key={p.poseId} data-pose={p.poseId} aria-pressed={p === pose}
          onClick={() => setSelected(p.poseId)}>
          {p.images[0]?.downloadStatus === 'downloaded' &&
            <img loading="lazy" src={actions.image(p.images[0].imageId, true)} alt="" />}
          {p.poseCode} · {p.nameZh}<small>{p.englishTitle} · {p.bindings.length} LoRA</small>
        </Button>)}
      </nav>
      {!pose ? <p>{copy.empty}</p> : <article key={pose.poseId}>
        <h3>{pose.nameZh} · {pose.englishTitle}</h3>
        <div className="kb-angles">{pose.images.map(i => <div key={i.imageId}>
          {i.downloadStatus === 'downloaded' ? <>
            <Button className="kb-option" onClick={() => setZoom(i.imageId)}><img src={actions.image(i.imageId, true)}
              alt={i.angleZh + ' · ' + i.angleEn} />{i.angleZh} · {i.angleEn}</Button>
            <Button className="kb-option" disabled={busy || !!running} onClick={() => run(async () => {
              const asset = await actions.lab(i.imageId);
              openLab(asset.id, loras.find(l => l.id === pose.bindings[0]?.loraId));
            })}>{copy.lab}</Button></> : i.angleZh}
        </div>)}</div>
        {pose.visionError && <p className="v2-fail">{pose.visionError}</p>}
        {pose.manualOverride && <p>{copy.override}</p>}
        <div className="v2-actions">
          <Button variant="secondary" disabled={busy || !!running} onClick={() => start('enrich', pose.poseId)}>{copy.rerun}</Button>
          {pose.visionTraceId && trace(pose.visionTraceId)}
        </div>
        <fieldset disabled={busy || !!running}>
          <form className="v2-fields" key={pose.visionTraceId} onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void run(async () => {
              await actions.save(pose.poseId, {
                englishTitle: String(form.get('englishTitle')),
                professionalTerms: String(form.get('terms')).split(/[,，]/).map(s => s.trim()).filter(Boolean),
                stagingGuidanceZh: String(form.get('stagingGuidanceZh')), stagingGuidanceEn: String(form.get('stagingGuidanceEn')),
              });
              setSaved(pose.poseId);
            });
          }}>
            <label>{copy.englishTitle}<input required name="englishTitle" defaultValue={pose.englishTitle} /></label>
            <label>{copy.terms}<input name="terms" defaultValue={pose.professionalTerms.join(', ')} /></label>
            {(['stagingGuidanceZh', 'stagingGuidanceEn'] as const).map(k =>
              <label key={k}>{copy[k]}<textarea name={k} rows={3} defaultValue={pose[k]} /></label>)}
            <Button type="submit">{saved === pose.poseId ? copy.saved : t.lab.save}</Button>
          </form>
          <Button disabled={busy || !!running} onClick={() => job.start(() => actions.rerank(pose.poseId))}>{copy.single}</Button>
          <h3>{copy.bindings} · {pose.bindings.length}</h3>
          {pose.bindings.map(b => <div key={b.loraId} className="kb-binding">
            <strong>{qualityLabel(b.quality)} {b.displayName}</strong> <small>{t.lab[b.installStatus ?? 'not_installed']}</small>
            <div>{copy[b.matchSource]} · {b.matchScore}/100 · {b.matchedTerms.join(', ')}</div>
            {b[copy.reason] && <div>{b[copy.reason]} · {b[copy.angle]}</div>}
            {b.rerankTraceId && trace(b.rerankTraceId)}
            <div>{t.lab.triggerWords} · {b.triggerWords} · {t.lab.defaultStrength} {b.recommendedStrength}</div>
            <Button variant="secondary" onClick={() => run(() => actions.remove(pose.poseId, b.loraId))}>{copy.remove}</Button>
          </div>)}
          <details><summary>{copy.add}</summary>
            <div className="v2-fields"><input placeholder={t.lab.search} value={search} onChange={e => setSearch(e.target.value)} /></div>
            <div className="kb-select">{loras.filter(l => !pose.bindings.some(b => b.loraId === l.id) &&
              [l.displayName, l.fileName, l.triggerWords].join(' ').toLowerCase().includes(search.toLowerCase()))
              .map(l => <Button className="kb-option" key={l.id} onClick={() => run(() => actions.add(pose.poseId, l.id))}>{l.displayName}</Button>)}</div>
          </details>
        </fieldset>
      </article>}
    </div>
    {zoom && <dialog ref={el => { if (el && !el.open) el.showModal(); }} onClose={() => setZoom('')}>
      <Button onClick={() => setZoom('')}>{t.close}</Button><img src={actions.image(zoom)} alt={zoom} />
    </dialog>}
  </section>;
}
