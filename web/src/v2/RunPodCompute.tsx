import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { defaultGpuIds, phases, type Catalog, type ComputeStatus, type Preview, type PublicCompute } from '@shared/v2/runpod';
import { computeApi as api } from '../api/runpod';
import { useI18n } from '../store/useI18n';

type Decision = { action: 'launch'; plan: Preview } | { action: 'stop' | 'terminate' | 'adopt'; id: string };
const rate = (value?: number | null) => value == null ? '—' : '$' + value + '/h';

export function RunPodCompute() {
  const { v2: { runpod: t } } = useI18n();
  const [state, setState] = useState<ComputeStatus>();
  const [prefs, setPrefs] = useState<PublicCompute>();
  const [key, setKey] = useState('');
  const [custom, setCustom] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<Catalog>();
  const [pending, decide] = useState<Decision>();
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [cleanup, setCleanup] = useState(false);
  const [message, show] = useState('');
  const [error, fail] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await api.status();
        if (closed) return;
        setState(next);
        setPrefs(old => old ?? next.settings);
        setIds(old => old.length ? old : [...new Set([...next.settings.preferredGpuIds, ...defaultGpuIds])]);
      } catch (e) {
        if (!closed) fail(String(e));
      }
      if (!closed) timer = setTimeout(refresh, 2500);
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (pending) dialog.current?.showModal();
  }, [pending]);
  if (!prefs || !state) return <p role="status">{error || '…'}</p>;
  const { job, activePodId: id, remainingIdleSeconds: seconds } = state;
  const step = phases.findIndex(p => p === job?.phase);
  const running = step >= 0;
  const failed = job?.phase === 'failed';
  const switchFailed = failed && job.failedPhase === 'switching_bridge';
  const recovered = failed && id && state.comfyOnline && state.bridgeOnline;
  const order = prefs.preferredGpuIds;
  const update = (value: Partial<PublicCompute>) => {
    setPrefs({ ...prefs, ...value });
    setDirty(true);
    show('');
  };
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    fail('');
    show('');
    try {
      await work();
      setState(await api.status());
    } catch (e) {
      fail(e instanceof Error ? e.message : t.failed);
    } finally {
      setBusy(false);
    }
  }
  const preview = (gpu?: string) => run(async () => decide({ action: 'launch', plan: await api.preview(gpu) }));
  function confirm(choice: Decision) {
    decide(undefined);
    void run(async () => {
      if (choice.action === 'launch') await api.launch(choice.plan);
      else await api.pod(choice.id, choice.action);
      setCatalog(undefined);
    });
  }
  function save(clearApiKey = false) {
    void run(async () => {
      const saved = await api.save({ ...prefs, apiKey: key, clearApiKey });
      setPrefs(saved);
      setKey('');
      setCatalog(undefined);
      setDirty(false);
      show(t.saved);
    });
  }
  function actions(podId: string) {
    return <div className="v2-actions">{(['stop', 'terminate'] as const).map(action =>
      <Button key={action} variant="secondary" disabled={running}
        onClick={() => decide({ action, id: podId })}>{t[action]}</Button>)}</div>;
  }
  const move = (i: number, delta: number) => {
    const next = [...ids];
    next.splice(i + delta, 0, ...next.splice(i, 1));
    setIds(next);
    update({ preferredGpuIds: next.filter(g => order.includes(g)) });
  };
  const availability = (online: boolean) => <strong className={online ? 'v2-pass' : ''}>{online ? t.online : t.offline}</strong>;
  return <fieldset className="rp-panel" disabled={busy}>
    <fieldset className="v2-card">
      <h2>{t.status}</h2>
      <div className="v2-actions">
        <strong>{id || t.empty}</strong>{state.activePodGpu} {rate(state.activePodHourlyUsd)}
        <span>ComfyUI {availability(state.comfyOnline)}</span><span>8199 {availability(state.bridgeOnline)}</span>
      </div>
      <div className="v2-actions">
        {t.idle} <strong>{!state.settings.idleShutdownEnabled ? t.off : !id ? '—' :
          Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')}</strong>
        <Button variant="secondary" disabled={!id} onClick={() => run(api.reset)}>{t.reset}</Button>
        {id && actions(id)}
      </div>
      <div className="v2-actions">
        {id && !running && (!state.bridgeOnline || switchFailed) &&
          <Button data-rp="reconnect" onClick={() => run(api.reconnect)}>{t.reconnect}</Button>}
        <Button data-rp="catalog" variant="secondary" disabled={dirty} onClick={() => run(async () =>
          setCatalog(await api.catalog()))}>{t.catalog}</Button>
        <Button data-rp="launch" disabled={dirty || !!id || running} onClick={() => preview()}>{t.launch}</Button>
      </div>
      {job && <div className="lab-progress">
        <strong>{recovered ? t.recovered : switchFailed ? t.connectFailed : t[job.phase]} · {job.elapsedSeconds}s</strong>
        {running && <><progress max={5} value={step + 1} />
          <div className="v2-actions"><label><input type="checkbox" checked={cleanup}
            onChange={e => setCleanup(e.target.checked)} />{t.cleanup}</label>
            <Button variant="secondary" onClick={() => run(() => api.cancel(cleanup))}>{t.cancel}</Button></div></>}
        <small>{job.failedPhase ? t[job.failedPhase] + ' · ' + job.reason : job.message}</small>
      </div>}
      {state.events.length > 0 && <details><summary>{t.history}</summary>{state.events.map(event =>
        <p key={event.at + event.message}>{new Date(event.at).toLocaleTimeString()} · {event.message}</p>)}</details>}
    </fieldset>
    {error && <p className="v2-fail" role="alert">{error}</p>}
    {catalog && <>
      <section className="v2-table"><h2>{t.candidates} · {catalog.dataCenterId || t.detect}</h2>
        <table><thead><tr><th>#</th><th>GPU</th><th>VRAM</th><th>USD/h</th><th>{t.stock}</th><th>{t.match}</th><th /></tr></thead>
          <tbody>{[...catalog.candidates, ...catalog.rejected].map((row, i) => <tr key={row.id}>
            <td>{row.reason ? '—' : i + 1}</td><td>{row.id}</td><td>{row.memoryInGb} GB</td><td>{rate(row.hourlyUsd)}</td>
            <td>{row.stockStatus}</td><td><strong className={row.recommended ? 'v2-pass' : ''}>
              {row.reason ? t[row.reason] : row.recommended ? t.recommended : t.eligible}</strong></td>
            <td><Button variant="secondary" disabled={!!row.reason || !!id || dirty || running}
              onClick={() => preview(row.id)}>{t.choose}</Button></td>
          </tr>)}</tbody></table>
      </section>
      <section className="v2-table"><h2>{t.pods}</h2>
        <table><thead><tr><th>ID</th><th>{t.name}</th><th>GPU</th><th>{t.state}</th><th>USD/h</th><th /></tr></thead>
          <tbody>{catalog.pods.map(p => <tr key={p.id}><td>{p.id}</td><td>{p.name}</td><td>{p.gpu}</td>
            <td>{p.status}</td><td>{rate(p.hourlyUsd)}</td><td><div className="v2-actions">
              <Button disabled={p.status !== 'RUNNING' || running} onClick={() => decide({ action: 'adopt', id: p.id })}>{t.adopt}</Button>
              {actions(p.id)}</div></td></tr>)}</tbody></table>
      </section>
    </>}
    <fieldset>
      <h2>{t.prefs}</h2>
      <div className="v2-fields">
        <label>{t.key}<input type="password" autoComplete="new-password" value={key}
          placeholder={prefs.apiKeyPreview || (prefs.apiKeyConfigured ? '****' : '')}
          onChange={e => { setKey(e.target.value); update({}); }} /></label>
        <Button variant="secondary" disabled={!prefs.apiKeyConfigured} onClick={() => save(true)}>{t.clear}</Button>
        {(['templateId', 'imageName', 'networkVolumeId', 'dataCenterId', 'podNamePrefix', 'containerDiskInGb',
          'minVramGb', 'minRamGb', 'maxHourlyPriceUsd', 'idleShutdownMinutes'] as const).map(field =>
          <label key={field}>{t[field]}<input name={field} value={prefs[field]} type={typeof prefs[field] === 'number' ? 'number' : 'text'}
            placeholder={field === 'dataCenterId' ? t.detect : undefined} step={field === 'maxHourlyPriceUsd' ? 0.01 : undefined}
            onChange={e => update({ [field]: e.target.type === 'number' ? Number(e.target.value) : e.target.value })} /></label>)}
        <label>{t.cloudType}<select value={prefs.cloudType} onChange={e => update({ cloudType: e.target.value as PublicCompute['cloudType'] })}>
          {['SECURE', 'COMMUNITY', 'ALL'].map(type => <option key={type}>{type}</option>)}</select></label>
        <label>{t.idleShutdownAction}<select value={prefs.idleShutdownAction}
          onChange={e => update({ idleShutdownAction: e.target.value as 'stop' | 'terminate' })}>
          <option value="terminate">{t.terminate}</option><option value="stop">{t.stop}</option></select></label>
      </div>
      {(['idleShutdownEnabled', 'autoBridgeSwitch'] as const).map(field =>
        <label key={field}><input type="checkbox" checked={prefs[field]} onChange={e => update({ [field]: e.target.checked })} /> {t[field]}</label>)}
      <h3>{t.preferred}</h3>
      {ids.map((gpu, i) => <div className="v2-actions rp-gpu" key={gpu}>
        <label><input type="checkbox" checked={order.includes(gpu)} onChange={e => update({
          preferredGpuIds: ids.filter(g => g === gpu ? e.target.checked : order.includes(g)),
        })} /> {gpu}</label>
        <Button variant="secondary" disabled={!i} onClick={() => move(i, -1)}>{t.up}</Button>
        <Button variant="secondary" disabled={i === ids.length - 1} onClick={() => move(i, 1)}>{t.down}</Button>
      </div>)}
      <div className="v2-actions v2-fields"><label>GPU ID<input value={custom} onChange={e => setCustom(e.target.value)} /></label>
        <Button variant="secondary" disabled={!custom.trim() || ids.includes(custom.trim())} onClick={() => {
          setIds([...ids, custom.trim()]);
          update({ preferredGpuIds: [...order, custom.trim()] });
          setCustom('');
        }}>{t.add}</Button></div>
      <div className="v2-actions"><Button data-rp="save" onClick={() => save()}>{t.save}</Button>
        <span role="status">{dirty ? t.unsaved : message}</span></div>
    </fieldset>
    {pending && <dialog className="v2-batch" ref={dialog} onClose={() => decide(undefined)} aria-label={t[pending.action]}>
      <h2>{t[pending.action]}</h2>
      {pending.action === 'launch' ? <>
        <p>{t.warning}</p>
        <strong>{pending.plan.gpuTypeId} · {rate(pending.plan.hourlyUsd)} · {pending.plan.cloudType}</strong>
        <p>{t.networkVolumeId} · {pending.plan.networkVolumeId || '—'} / {pending.plan.dataCenterId || '—'}</p>
        <p>{pending.plan.templateId ? t.templateId : t.imageName} · {pending.plan.templateId || pending.plan.imageName}</p>
      </> : <><strong>{pending.id}</strong>
        <p>{pending.action === 'terminate' ? t.destroy : pending.action === 'stop' ? t.stopNote : t.adoptNote}</p></>}
      <div className="v2-actions"><Button variant="secondary" data-rp="dismiss" onClick={() => decide(undefined)}>{t.cancel}</Button>
        <Button onClick={() => confirm(pending)}>{t.confirm}</Button></div>
    </dialog>}
  </fieldset>;
}
