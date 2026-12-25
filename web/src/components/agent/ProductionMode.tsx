import type { AgentExecutionMode } from '@shared/types';
import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { ProductionChoice, ProductionStatus } from '@shared/production';
import { api } from '../../api/client';
import { useI18n } from '../../store/useI18n';
import './production-mode.css';

export function useProduction(projectId?: string, state?: string) {
  const [saved, setSaved] = useState<{ id?: string; status: ProductionStatus }>();
  const status = saved?.id === projectId ? saved?.status : undefined;
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    void api.production(projectId).then(value => {
      if (live) setSaved({ id: projectId, status: value });
    }, () => { if (live) setSaved(undefined); });
    return () => { live = false; };
  }, [projectId, state]);

  const save = async (choice: ProductionChoice | null, targets: ProductionStatus['targets']) => {
    const result = projectId ? await api.production(projectId, false, choice)
      : { targets, active: choice ? { ...choice, reservedUsd: 0 } : undefined };
    setSaved({ id: projectId, status: result });
  };
  const reconcile = async () => {
    if (!projectId || !status?.pending) return;
    setSaved({ id: projectId, status: await api.reconcileProduction(projectId, status.pending) });
  };
  return { projectId, status, save, reconcile };
}

type Settings = ReturnType<typeof useProduction>;

export function WorkflowMode({ mode, change, settings }: {
  mode: AgentExecutionMode;
  change: (mode: AgentExecutionMode) => void;
  settings?: Settings;
}) {
  const copy = useI18n().production;
  return (
    <div className="otv-composer-settings-group">
      <div className="otv-composer-settings-label">{copy.workflow}</div>
      <div className="otv-composer-seg">
        {(['auto', 'plan', 'canvas-only'] as const).map(id => (
          <Button key={id} variant="plain" type="button" className="otv-composer-seg-btn" data-composer-mode={id}
            data-active={mode === id && !(id === 'auto' && settings?.status?.active) || undefined} onClick={() => change(id)}>
            {copy[id]}
          </Button>
        ))}
      </div>
      {settings && <ProductionMode key={settings.projectId} settings={settings} enabled={mode === 'auto'} />}
    </div>
  );
}

function ProductionMode({ settings, enabled }: { settings: Settings; enabled: boolean }) {
  const copy = useI18n().production;
  const { status, projectId, save } = settings;
  const [catalog, setCatalog] = useState<ProductionStatus>();
  const [selected, select] = useState<string[]>([]);
  const [operations, allow] = useState<ProductionChoice['operations']>([]);
  const [remember, setRemember] = useState(false);
  const [budget, setBudget] = useState('0');
  const [error, setError] = useState(false);
  const [verified, verify] = useState<string>();
  const [busy, setBusy] = useState(false);
  const active = status?.active;
  async function submit(choice: ProductionChoice | null) {
    setBusy(true);
    try {
      await save(choice, catalog?.targets ?? []);
      if (!choice && !catalog) setCatalog(await api.production(projectId, true));
      setError(false);
      select([]);
      allow([]);
      setBudget('0');
      setRemember(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="otv-production" onToggle={event => {
      if (!event.currentTarget.open || active || !enabled) return;
      setError(false);
      void api.production(projectId, true).then(setCatalog, () => setError(true));
    }}>
      <summary>{copy.title}{active && ' · $' + active.reservedUsd + ' / $' + active.budgetUsd}</summary>
      <p>{copy.scope} {!projectId && copy.newProject}</p>
      {!enabled && <p>{copy.mode}</p>}
      {error && <p role="alert">{copy.error}</p>}
      {status?.pending && <div>
        <p>{status.pending.nodeId} · {status.pending.jobId}</p>
        <label><input type="checkbox" checked={verified === status.pending.jobId}
          onChange={e => verify(e.target.checked ? status.pending?.jobId : undefined)} />{copy.verified}</label>
        <Button type="button" variant="secondary" disabled={busy || verified !== status.pending.jobId}
          onClick={() => {
            setBusy(true);
            void settings.reconcile().then(() => setError(false), () => setError(true)).finally(() => setBusy(false));
          }}>{copy.reconcile}</Button>
      </div>}
      {status?.suspended ? <>
        <p role="alert">{copy.suspended}</p>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void submit(null)}>{copy.revoke}</Button>
      </> : active ? <>
        {active.remember && <p>{copy.remember}</p>}
        <p>{active.operations.map(op => copy[op === 'workflow' ? 'workflowRun' : op]).join(' · ')}</p>
        {status.targets.filter(item => active.targets.includes(item.token)).map(item =>
          <p key={item.token}>{item.provider} · {item.model}<br />{item.endpoint}</p>)}
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void submit(null)}>{copy.revoke}</Button>
      </> : enabled && <>
        {!error && !catalog && <p>{copy.loading}</p>}
        {catalog && !catalog.targets.length && <p>{copy.empty}</p>}
        {catalog?.targets.map(item => (
          <label key={item.token}>
            <input type="checkbox" checked={selected.includes(item.token)} onChange={event =>
              select(event.target.checked ? [...selected, item.token] : selected.filter(token => token !== item.token))} />
            {item.provider} · {item.model}<br />{item.endpoint}<br />{item.companion ? copy.h3 : item.model === 'local/minimax-h3-fl2va' ? copy.frames : copy.paid}
          </label>
        ))}
        {(['node', 'workflowRun', 'assembly'] as const).map(key => {
          const op = key === 'workflowRun' ? 'workflow' : key;
          return <label key={op}><input type="checkbox" data-operation={op} checked={operations.includes(op)}
            onChange={event => allow(event.target.checked ? [...operations, op] : operations.filter(value => value !== op))} />
            {copy[key]}</label>;
        })}
        {projectId && <label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
          {copy.remember}</label>}
        <label>{copy.budget}
          <input type="number" min="0" max="1000000" step="0.01" value={budget} onChange={e => setBudget(e.target.value)} />
        </label>
        <Button type="button" variant="secondary" disabled={busy || !selected.length || !operations.some(op => op !== 'assembly') || !budget || Number(budget) < 0}
          onClick={() => void submit({ operations, targets: selected, budgetUsd: Number(budget), ...(projectId && remember && { remember }) })}>{copy.enable}</Button>
      </>}
    </details>
  );
}

export function ProductionStatusChip({ settings, open, resume }: { settings: Settings; open: () => void; resume?: () => void }) {
  const copy = useI18n().production;
  const { active, pause } = settings.status ?? {};
  if (!active && !pause) return null;
  const reason = pause && ({ budget: copy.limit, scope: copy.outside, changed: copy.changed, uncertain: copy.uncertain,
    approval: copy.approval, busy: copy.busy, review: copy.review })[pause];
  return <>
    <Button type="button" variant="plain" className="otv-mode-status-chip" onClick={open}
      title={reason || settings.status?.targets.filter(item => active?.targets.includes(item.token)).map(item => item.model + ' · ' + item.endpoint).join('\n')}>
      {pause ? copy.paused : copy.title}{active && ' · $' + active.reservedUsd + ' / $' + active.budgetUsd}
    </Button>
    {reason && <span className="otv-composer-settings-hint" role="status">{reason}</span>}
    {resume && pause && pause !== 'uncertain' && pause !== 'busy' &&
      <Button variant="secondary" size="sm" type="button" onClick={resume}>{copy.resume}</Button>}
  </>;
}
