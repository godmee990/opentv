import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { Popover, PopoverContent, PopoverTrigger } from 'open-design-ui/popover';
import { phases, type GpuOffer, type TeamStatus } from '@shared/v2/runpod';
import { computeApi as api } from '../../api/runpod';
import { useI18n } from '../../store/useI18n';
import { LazyStyle } from '../common/LazyStyle';
import styles from './team-gpu.css?inline';

type Decision = { offer: GpuOffer } | { pod: string; busy: boolean };
type Copy = ReturnType<typeof useI18n>['v2']['runpod'];

function explain(job: NonNullable<TeamStatus['job']>, t: Copy) {
  const detail = job.reason || job.message;
  const code = detail.match(/\b(?:E[A-Z]{3,}|HTTP \d{3}|[A-Za-z0-9-]+\.(?:mjs|json))\b/)?.[0];
  if (detail.includes('LoRA')) return t.syncFailed + (code ? ' · ' + code : '');
  if (/timed out/i.test(detail)) return t.timedOut;
  if (/render/i.test(detail)) return t.interrupted;
  if (/network request/i.test(detail)) return t.networkError;
  if (/eligible GPU/i.test(detail)) return t.noOffer;
  if (/quote changed/i.test(detail)) return t.changed;
  if (/missing config/i.test(detail)) return t.missingConfig;
  const hint = job.failedPhase === 'switching_bridge' ? t.bridgeFailure : t.checkPolicy;
  return code ? hint + ' · ' + code : hint;
}

export default function TeamGpu({ chat = false }: { chat?: boolean }) {
  const t = useI18n().v2.runpod;
  const [snapshot, setSnapshot] = useState<{ state: TeamStatus; at: number }>();
  const [now, setNow] = useState(Date.now);
  const [decision, decide] = useState<Decision>();
  const [ack, acknowledge] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, notify] = useState('');
  const [offline, setOffline] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const revision = useRef(0);
  async function refresh() {
    const id = ++revision.current;
    const state = await api.team();
    if (revision.current === id) {
      setSnapshot({ state, at: Date.now() });
      setOffline(false);
    }
    return state;
  }
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let interval = 10000;
      try {
        const state = await refresh();
        if (phases.some(p => state.job?.phase === p)) interval = 2500;
      } catch {
        if (!closed) setOffline(true);
      }
      if (!closed) timer = setTimeout(poll, interval);
    }
    void poll();
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { closed = true; clearInterval(tick); clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (decision) dialog.current?.showModal();
  }, [decision]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => notify(''), 4500);
    return () => clearTimeout(timeout);
  }, [notice]);

  async function run(action: () => Promise<void>, failure = t.changed) {
    setPending(true);
    notify('');
    try {
      await action();
    } catch {
      notify(failure);
      await refresh().catch(() => setOffline(true));
    } finally {
      setPending(false);
    }
  }
  if (chat && offline) return null;
  if (!snapshot) return offline ? <small role="status">{t.unavailable}</small> : null;
  const { state, at } = snapshot;
  const { activePodId: id, job, settings, comfyOnline, bridgeOnline } = state;
  const running = phases.some(p => p === job?.phase);
  const failed = job?.phase === 'failed' && !(id && comfyOnline && bridgeOnline);
  const elapsed = Math.max(0, Math.floor((now - at) / 1000));
  const remaining = Math.max(0, state.remainingIdleSeconds - elapsed);
  const clock = settings.idleShutdownEnabled ? Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0') : t.off;
  const rate = (usd?: number) => usd == null ? '' : ' · $' + usd.toFixed(2) + t.perHour;
  const model = state.activePodGpu?.replace(/^NVIDIA (?:GeForce )?/, '').replace(/ PCIe$/, '') || 'GPU';
  const comfy = 'ComfyUI ' + (comfyOnline ? t.online : t.offline);
  const bridge = '8199 ' + (bridgeOnline ? t.online : t.offline);
  const title = id ? [id, state.activePodGpu, comfy, bridge].join(' · ') : settings.apiKeyConfigured ? t.gpuOffline : t.configure;
  const color = offline || !id || !comfyOnline ? 'off' : bridgeOnline ? 'online' : 'partial';
  const reconnect = id && comfyOnline && !bridgeOnline;
  const interrupt = decision && 'pod' in decision && (decision.busy || state.busy);
  const controls = running ? null : id ? <>
    {!chat && <Button size="xs" variant="plain" disabled={pending || offline} data-gpu="reset" onClick={() => run(async () => {
      await api.touch();
      await refresh();
      notify(t.timerReset);
    })}>{t.reset}</Button>}
    {reconnect && <Button size="xs" disabled={pending || offline} data-gpu="reconnect"
      onClick={() => run(async () => { await api.reconnect(); await refresh(); })}>{chat ? t.chatReconnect : t.reconnect}</Button>}
    <Button size="xs" variant="plain" className="gpu-end" data-gpu="end" disabled={pending || offline}
      onClick={() => run(async () => {
        const current = await refresh();
        if (current.activePodId !== id) return notify(t.changed);
        acknowledge(false);
        decide({ pod: id, busy: current.busy !== false });
      })}>{chat ? t.chatEnd : t.endGpu}</Button>
  </> : <Button size="xs" disabled={pending || offline || !settings.apiKeyConfigured} data-gpu="start"
    onClick={() => run(async () => decide({ offer: await api.offers() }), t.noOffer)}>{chat ? t.chatStart : failed ? t.retry : t.startGpu}</Button>;
  return <div className={chat ? "team-gpu gpu-chat" : "otv-header-pill team-gpu"} title={title} data-status={color}>
    <LazyStyle id="team-gpu" css={styles} />
    <Popover triggerMode="click">
      <PopoverTrigger render={<Button size="xs" variant="plain" data-gpu="status" aria-label={title}>
        <span className="gpu-light" data-running={running} />
        {offline ? t.unavailable : running && job ? <>{t[job.phase]} · {job.elapsedSeconds + elapsed}{t.seconds}</> : <>
          <span className="gpu-name">{id ? model + rate(state.activePodHourlyUsd) : chat ? t.chatOffline : t.gpuOffline}</span>
          {id && <>{(!chat || !comfyOnline) && <span className="gpu-health" data-up={comfyOnline}>{comfy}</span>}
            {!chat && <span className="gpu-health" data-up={bridgeOnline}>{bridge}</span>}<span title={t.idle}>{chat && t.remaining + " "}{clock}</span></>}
          {failed && <span className="gpu-end">{t.failed}</span>}
        </>}
      </Button>} />
      <PopoverContent placement="bottom-end" className="gpu-details" sideOffset={8}>
        <strong>{t.progress}</strong>
        <p>{title}</p>
        {job && <p>{!failed && job.phase === 'failed' ? t.recovered : t[job.failedPhase || job.phase]} · {job.elapsedSeconds + (running ? elapsed : 0)}{t.seconds}</p>}
        {running && <progress max={5} value={phases.findIndex(phase => phase === job?.phase) + 1} />}
        {failed && job && <p role="alert">{job.failedPhase === 'switching_bridge' && t.connectFailed} {explain(job, t)}</p>}
        <div className="gpu-controls">{controls}</div>
        {!!state.events.length && <strong>{t.history}</strong>}
        {state.events.slice(0, 6).map(({ phase, at }, i) => phase && <div key={at + '-' + i}>
          {new Date(at).toLocaleTimeString()} · {t[phase]}</div>)}
      </PopoverContent>
    </Popover>
    <div className="gpu-controls">{controls}</div>
    {notice && <span role="status" className="gpu-notice">{notice}</span>}
    {decision && <dialog className="gpu-confirm" ref={dialog} onClose={() => decide(undefined)}>
      <h3>{'offer' in decision ? t.startGpu : t.endGpu}</h3>
      {'offer' in decision ? <>
        <p>{t.estimate}</p>
        <strong>{decision.offer.gpuTypeId}{rate(decision.offer.hourlyUsd)}</strong>
        <p>{t.warning}</p>
      </> : <>
        <strong>{decision.pod} · {model}{rate(state.activePodHourlyUsd)}</strong><p>{t.endNote}</p>
        {interrupt && <><p role="alert">{t.interrupt}</p><label><input type="checkbox" checked={ack}
          onChange={e => acknowledge(e.target.checked)} /> {t.acknowledge}</label></>}
      </>}
      <div className="gpu-controls">
        <Button variant="secondary" data-gpu="cancel" onClick={() => dialog.current?.close()}>{t.cancel}</Button>
        <Button data-gpu="confirm" disabled={pending || !!interrupt && !ack || running || offline ||
          ('pod' in decision ? decision.pod !== id : !!id)} onClick={() => run(async () => {
            decide(undefined);
            if ('offer' in decision) await api.start(decision.offer);
            else await api.terminate(decision.pod, !!interrupt && ack);
            await refresh();
          })}>{t.confirm}</Button>
      </div>
    </dialog>}
  </div>;
}
