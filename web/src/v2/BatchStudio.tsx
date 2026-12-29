import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { Lora } from '@shared/v2/lab';
import type { ActionPose } from '@shared/v2/actions';
import { batchProgress, benchmarkCandidates, canRetryItem, type Batch, type BatchInput } from '@shared/v2/batch-eval';
import { actions } from '../api/actions';
import { batches } from '../api/batch';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';
import { BatchButton } from './BatchButton';
import { BatchGrid } from './BatchGrid';
import { ItemProgress, Progress } from './BatchProgress';
import { OutputQuality } from './OutputQuality';
import { qualityLabel } from './LoraQuality';
import css from './batch.css?inline';

function defaults(): BatchInput {
  return { mode: 'lora_only', qualityPreset: 'fast', durationSec: 5, autoInstall: false, loraIds: [],
    seed: crypto.getRandomValues(new Uint32Array(1))[0] };
}

export function BatchStudio({ model, openTrace }: { model: string; openTrace: (id: string) => void }) {
  const t = useI18n().v2;
  const copy = t.batch;
  const [input, setInput] = useState(defaults);
  const [items, setItems] = useState<Lora[]>([]);
  const [poses, setPoses] = useState<ActionPose[]>([]);
  const [history, setHistory] = useState<Batch[]>([]);
  const [batch, setBatch] = useState<Batch>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fail = (e: Error) => setError(e.message);
  const refresh = async () => setItems(await lab.loras());
  useEffect(() => {
    let live = true;
    Promise.all([lab.loras(), batches.list(), actions.list()]).then(([rows, list, options]) => {
      if (!live) return;
      setItems(rows);
      setHistory(list);
      setBatch(list.find(b => ['running', 'preparing', 'cancelling', 'paused'].includes(b.status)) ?? list[0]);
      setPoses(options);
    }).catch(fail);
    return () => { live = false; };
  }, []);
  const running = batch?.status === 'running';
  const preparing = batch?.status === 'preparing';
  const pending = batch?.items.filter(i => i.included && i.status === 'pending').length ?? 0;
  const active = batch?.status === 'cancelling' || batch?.items.some(i => ['rendering', 'installing'].includes(i.status));
  useEffect(() => {
    if (!batch || busy || !(running || preparing || active)) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    function poll(id: string) {
      timer = setTimeout(() => batches.get(id).then(b => {
        if (live) { setBatch(b); setError(''); }
      }).catch(e => { if (live) { fail(e); poll(id); } }), 1200);
    }
    poll(batch.batchId);
    return () => { live = false; clearTimeout(timer); };
  }, [batch, busy, running, preparing, active]);
  function patch(values: Partial<BatchInput>) {
    setInput(prev => ({ ...prev, ...values }));
  }
  async function perform(request: Promise<Batch>) {
    setError('');
    setBusy(true);
    try {
      const next = await request;
      setBatch(next);
      setHistory(list => [next, ...list.filter(b => b.batchId !== next.batchId)]);
    } catch (e) {
      fail(e as Error);
    } finally {
      setBusy(false);
    }
  }
  const selected = new Set(input.loraIds);
  const progress = batch && batchProgress(batch);
  const included = progress?.included ?? [];
  const count = (b: Batch) => b.items.filter(i => i.included).length;
  const selection = (b: Batch) => `${copy.included} ${count(b)} / ${b.items.length}`;
  const cancel = batch && (running || preparing) && <Button size="sm" variant="secondary" data-eval-cancel="" disabled={busy}
    onClick={event => {
      event.stopPropagation();
      event.preventDefault();
      void perform(batches.action(batch.batchId, 'cancel'));
    }}>{copy.cancel}</Button>;
  const locked = busy || preparing || running || active;
  return <div className="lab-main eval-studio">
    <style>{css}</style>
    <div className="v2-actions">
      <Button disabled={busy} variant="secondary" onClick={() => { setBatch(undefined); setInput(defaults()); setError(''); }}>{copy.create}</Button>
      <label>{copy.history} <select value={batch?.batchId ?? ''} disabled={busy}
        onChange={e => void perform(batches.get(e.target.value))}>
        <option disabled value="">{copy.create}</option>
        {history.map(b => <option key={b.batchId} value={b.batchId}>{b.title} · {selection(b)}</option>)}
      </select></label>
      {cancel}
    </div>
    {error && <p role="alert">{error}</p>}
    {!batch || !progress ? <section className="lab-panel">
      <div className="v2-actions">
        {(['lora_only', 'with_action'] as const).map(mode => <Button key={mode} data-mode={mode}
          variant={input.mode === mode ? 'primary' : 'secondary'} onClick={() => patch({ mode })}>
          {mode === 'lora_only' ? copy.solo : copy.action}</Button>)}
        {input.mode === 'with_action' && <label>{copy.pose} <select value={input.poseId ?? ''}
          onChange={e => patch({ poseId: e.target.value || undefined })}>
          <option value="">{copy.bound}</option>
          {poses.map(p => <option key={p.poseId} value={p.poseId}>{p.poseCode} · {p.nameZh} · {p.englishTitle}</option>)}
        </select></label>}
      </div>
      <div className="v2-actions">
        {(['installed', 'curated'] as const).map(preset => <Button key={preset} variant="secondary" data-preset={preset}
          onClick={() => patch({ loraIds: benchmarkCandidates(items, preset).map(i => i.id) })}>{copy[preset]}</Button>)}
        <strong>{copy.selected} · {selected.size}</strong>
      </div>
      <details><summary>{copy.manual}</summary>
        <input type="search" placeholder={t.lab.search} value={query} onChange={e => setQuery(e.target.value)} />
        <div className="eval-picks">{items.filter(i => (i.displayName + i.fileName).toLowerCase().includes(query.toLowerCase())).map(i =>
          <label key={i.id}><input type="checkbox" checked={selected.has(i.id)} onChange={e => {
            if (e.target.checked) selected.add(i.id);
            else selected.delete(i.id);
            patch({ loraIds: [...selected] });
          }} />{qualityLabel(i.quality)} {i.displayName} · {t.lab.badges[i.installStatus ?? 'not_installed']}</label>)}</div>
      </details>
      <div className="v2-fields v2-numbers">
        <OutputQuality value={input} patch={patch} />
        <label>{t.seed}<input type="number" min="0" value={input.seed} onChange={e => patch({ seed: Number(e.target.value) })} /></label>
      </div>
      <div className="v2-actions">
        <label><input type="checkbox" checked={input.autoInstall} onChange={e => patch({ autoInstall: e.target.checked })} />{copy.auto}</label>
        <Button data-eval-create="" disabled={busy || !selected.size} onClick={() => void perform(batches.create(input))}>{copy.create} ({selected.size})</Button>
      </div>
    </section> : <section className="lab-panel">
      <div className="v2-actions">
        <strong>{copy.states[batch.status]} · {progress.succeeded} / {included.length}</strong>
        <span>{batch.mode === 'lora_only' ? copy.solo : copy.action} · {batch.width}×{batch.height} · {batch.durationSec}s · {t.seed} {batch.seed}</span>
        <BatchButton title={copy.prepare} kind="eval" count={pending} disabled={!!locked || !pending} model={model}
          run={() => void perform(batches.action(batch.batchId, 'prepare'))} />
        {running ? <Button disabled={busy} onClick={() => void perform(batches.action(batch.batchId, 'pause'))}>{copy.pause}</Button> :
          <Button data-eval-start="" disabled={busy || preparing || batch.status === 'cancelling' || !included.some(i => i.status === 'prepared')}
            onClick={() => void perform(batches.action(batch.batchId, 'start'))}>{batch.status === 'paused' ? copy.resume : copy.start}</Button>}
      </div>
      <details open={batch.status !== 'completed'}><summary>
        {copy.prepare} · {progress.prepared} / {included.length}
        <span className="eval-controls">
          {[false, true].map(value => <Button key={String(value)} size="sm" variant="secondary" data-include-all={String(value)}
            disabled={locked || count(batch) === (value ? batch.items.length : 0)}
            onClick={event => {
              event.stopPropagation();
              event.preventDefault();
              void perform(batches.includeAll(batch.batchId, value));
            }}>{value ? copy.includeAll : copy.uncheck}</Button>)}
          {cancel}
          <strong>{selection(batch)}</strong>
        </span>
        <Progress label={progress.rendering ? copy.renderProgress : copy.draftProgress} percent={progress.percent}
          status={batch.status} start={running || preparing ? batch.updatedAt : undefined}
          detail={progress.completed + ' / ' + included.length} />
      </summary>
        {batch.items.map(i => <div key={i.itemId} className="lab-panel">
          <div className="v2-actions">
            <label><input type="checkbox" checked={i.included} disabled={locked || i.status === 'succeeded'}
              onChange={e => void perform(batches.edit(i, { included: e.target.checked }))} />{copy.include}</label>
            <strong>{i.loraFileName}</strong>
            {i.draftTraceId && i.status !== 'pending' && <Button size="sm" variant="ghost" onClick={() => openTrace(i.draftTraceId!)}>{i.draftTraceId}</Button>}
            {['pending', 'prepared'].includes(i.status) && <Button variant="secondary" disabled={busy || preparing}
              onClick={() => void perform(batches.item(i, 'skip'))}>{copy.skip}</Button>}
            {canRetryItem(i) && <Button data-eval-retry="" disabled={locked} onClick={() => void perform(batches.item(i, 'retry'))}>{copy.retry}</Button>}
          </div>
          <ItemProgress item={i} model={model} />
          {i.status === 'failed' && i.error && <p role="alert" title={i.error}>{i.error.length > 160 ? i.error.slice(0, 157) + '…' : i.error}</p>}
          {i.status === 'prepared' && <div className="eval-row">
            <label>{t.lab.draft}<textarea rows={4} disabled={locked} defaultValue={i.draftZh}
              onBlur={e => { if (e.target.value !== i.draftZh) void perform(batches.edit(i, { draftZh: e.target.value })); }} /></label>
            <label>{t.lab.final}<textarea rows={4} disabled={locked} defaultValue={i.ref2vaPromptEn}
              onBlur={e => { if (e.target.value !== i.ref2vaPromptEn) void perform(batches.edit(i, { ref2vaPromptEn: e.target.value })); }} /></label>
            <label>{t.loraStrength} <input type="number" min="-2" max="2" step="0.05" disabled={locked} defaultValue={i.loraStrength}
              onBlur={e => { if (e.target.valueAsNumber !== i.loraStrength) void perform(batches.edit(i, { loraStrength: e.target.valueAsNumber })); }} /></label>
          </div>}
        </div>)}
      </details>
    </section>}
    <BatchGrid key={batch?.batchId} batch={batch} items={items} refresh={refresh} openTrace={openTrace} fail={fail}
      update={item => setItems(list => list.map(i => i.id === item.id ? item : i))} />
  </div>;
}
