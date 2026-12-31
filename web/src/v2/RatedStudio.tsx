import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { groupDirectorLoras } from '@shared/v2/director-studio';
import type { DirectorDetail, DirectorSession, DirectorShot } from '@shared/v2/director-studio';
import type { LoraRun } from '@shared/v2/lab';
import { useI18n } from '../store/useI18n';
import { actions } from '../api/actions';
import { director } from '../api/director';
import { lab } from '../api/lab';
import { v2 } from '../api/v2';
import { ApiError } from '../api/client';
import { SequenceStudio } from './SequenceStudio';
import { DirectorImage } from './DirectorImage';
import { DirectorChat } from './DirectorChat';
import { DirectorPipeline } from './DirectorPipeline';
import ratedStyles from './rated.css?inline';

async function load() {
  const [sessions, poses, loras, assets, settings] = await Promise.all([
    director.list(), actions.list(), lab.loras(), lab.assets(), v2.creativeDefaults(),
  ]);
  return { sessions, poses, loras, assets, model: settings.openrouter.sensitiveModel || settings.openrouter.defaultModel };
}

function errorMessage(error: Error) {
  const body = error instanceof ApiError ? error.body as { traceId?: string; error?: { traceId?: string } } | undefined : undefined;
  const trace = body?.traceId ?? body?.error?.traceId;
  return trace && !error.message.includes(trace) ? error.message + ' · ' + trace : error.message;
}

export function RatedStudio({ openTrace }: { openTrace: (id: string) => void }) {
  const t = useI18n().v2;
  const d = t.rated;
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof load>>>();
  const [detail, setDetail] = useState<DirectorDetail>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(Promise.resolve());
  const fail = useCallback((e: Error) => setError(errorMessage(e)), []);
  const shot = detail?.shots[0];
  const session = detail?.session;
  const run = detail?.run;
  const multi = session?.mode === 'sequence';
  const running = !!session && ['expanding','planning','rendering','stitching'].includes(session.sequenceStatus);
  const interrupted = multi && !running && detail?.shots.find(s => s.status === 'rendering')?.runId;
  const active = run?.status === 'running' || run?.status === 'queued';
  useEffect(() => {
    let mounted = true;
    load().then(async data => {
      const initial = data.sessions[0] && await director.get(data.sessions[0].sessionId);
      if (mounted) {
        setCatalog(data);
        setDetail(initial);
      }
    }).catch(fail);
    return () => { mounted = false; };
  }, [fail]);
  function setRun(next: LoraRun | null) {
    setDetail(prev => prev && { ...prev, run: next });
  }
  useEffect(() => {
    if (multi && (running || interrupted) && session) {
      let mounted = true;
      const timer = setTimeout(() => (interrupted ? lab.run(interrupted) : Promise.resolve())
        .then(() => director.get(session.sessionId)).then(next => {
          if (!mounted) return;
          setDetail(next);
          if (session.sequenceStatus === 'rendering' && next.session.sequenceStatus !== 'rendering') {
            void lab.loras().then(loras => setCatalog(prev => prev && { ...prev, loras })).catch(fail);
          }
        }).catch(fail), 900);
      return () => { mounted = false; clearTimeout(timer); };
    }
    if (!active || !run) return;
    let mounted = true;
    const timer = setTimeout(() => lab.run(run.runId).then(next => {
      if (mounted) setRun(next);
    }).catch(fail), 1500);
    return () => { mounted = false; clearTimeout(timer); };
  }, [run, active, fail, multi, running, session, interrupted]);

  function queue(write: () => Promise<unknown>) {
    setSaving(true);
    setError('');
    const task = pending.current.catch(fail).then(async () => { await write(); });
    pending.current = task;
    task.catch(fail).finally(() => { if (pending.current === task) setSaving(false); });
  }
  function patch(data: Partial<DirectorShot>) {
    if (!shot || !detail) return;
    const next = { ...shot, ...data };
    if (next.loraId !== shot.loraId) {
      next.customTriggerWords = catalog?.loras.find(item => item.id === next.loraId)?.triggerWords ?? null;
    }
    if (next.ref2vaPromptZh !== shot.ref2vaPromptZh) next.ref2vaZhDirty = !!next.ref2vaPromptZh.trim();
    const pose = (data.poseId || data.poseImageId) && catalog?.poses.find(p => p.poseId === next.poseId);
    const session = pose ? { ...detail.session, title: pose.nameZh } : detail.session;
    setDetail({ ...detail, session, shots: [next] });
    if (pose) setCatalog(prev => prev && { ...prev, sessions: prev.sessions.map(row =>
      row.sessionId === session.sessionId ? session : row) });
    queue(async () => {
      const saved = await director.save(next);
      if (pose && next.poseId === shot.poseId && next.poseImageId === shot.poseImageId) await director.update(session);
      touch(saved.sessionId, saved.updatedAt);
    });
  }
  function touch(id: string, updatedAt: string) {
    setCatalog(prev => prev && { ...prev, sessions: prev.sessions.map(row =>
      row.sessionId === id ? { ...row, updatedAt } : row) });
  }
  function update(data: Partial<DirectorSession>) {
    if (!session || !detail || !catalog) return;
    const next = { ...session, ...data };
    setDetail({ ...detail, session: next });
    setCatalog({ ...catalog, sessions: catalog.sessions.map(s => s.sessionId === next.sessionId ? next : s) });
    queue(async () => touch(next.sessionId, (await director.update(next)).updatedAt));
  }
  async function perform(name: string, work: () => Promise<void>) {
    setBusy(name);
    setError('');
    try {
      await pending.current;
      await work();
      return true;
    } catch (e) {
      setError(e instanceof Error ? errorMessage(e) : t.fail);
      return false;
    } finally {
      setBusy('');
    }
  }
  if (!catalog) return <p role="status">{error || t.loading}</p>;
  const { sessions, assets, poses, loras, model } = catalog;
  return <div className="rated">
    <style>{ratedStyles}</style>
    {error && !multi && <p role="alert" className="v2-fail">{error}</p>}
    <fieldset className="rated-layout" disabled={!!busy && busy !== 'sequence'}>
      <nav inert={!!busy} className="rated-sessions" aria-label={d.session}>
        <Button data-director="new" onClick={() => perform('new', async () => {
          const next = await director.create(d.session + ' 1');
          setDetail(next);
          setCatalog({ ...catalog, sessions: [next.session, ...sessions] });
        })}>{d.newSession}</Button>
        {sessions.map(row => <Button key={row.sessionId} variant="ghost" data-director="session"
          aria-pressed={row.sessionId === session?.sessionId} onClick={() =>
            perform('select', async () => setDetail(await director.get(row.sessionId)))}>
          <span>{row.title}<small>{new Date(row.updatedAt).toLocaleString()}</small></span>
        </Button>)}
        {session && <Button disabled={active || running} variant="ghost" onClick={() => {
          if (window.confirm(d.delete)) void perform('delete', async () => {
            await director.remove(session.sessionId);
            const rows = await director.list();
            setCatalog({ ...catalog, sessions: rows });
            setDetail(rows[0] && await director.get(rows[0].sessionId));
          });
        }}>{t.lab.remove}</Button>}
      </nav>
      <fieldset>
        {session && <div className="v2-actions">
          {(['single','sequence'] as const).map(mode => <Button key={mode} data-mode={mode} variant="ghost"
            aria-pressed={session.mode === mode} disabled={!!busy || active || running}
            onClick={() => perform('mode', async () => setDetail(await director.mode(session.sessionId, mode, session.storyBible)))}>
            {d[mode]}</Button>)}
        </div>}
        {multi && detail ? <SequenceStudio error={error} key={detail.session.sessionId} model={model} detail={detail} assets={assets} poses={poses}
          loras={loras} openTrace={openTrace} fail={fail} running={running} locked={!!busy} saving={saving}
          refresh={() => lab.loras().then(rows => setCatalog(prev => prev && { ...prev, loras: rows })).catch(fail)}
          edit={next => {
            setDetail({ ...detail, shots: detail.shots.map(s => s.shotId === next.shotId ? next : s) });
            queue(() => director.save(next));
          }}
          execute={fn => perform('sequence', async () => {
            const next = await fn();
            setDetail(next);
            setCatalog(prev => prev && { ...prev, sessions: prev.sessions.map(row =>
              row.sessionId === next.session.sessionId ? next.session : row) });
          })} /> : <>
        <div className="v2-actions">
          {session && <>
            <label>{d.model} <input value={session.model ?? ''} placeholder={model}
              onChange={e => update({ model: e.target.value || null })} /></label>
            <details><summary>{d.params}</summary>
              <div className="v2-fields v2-numbers">
                <label>{d.title}<input value={session.title} onChange={e => update({ title: e.target.value })} /></label>
                {(['temperature', 'maxTokens', 'topP'] as const).map(key => <label key={key}>{key}
                  <input type="number" step={key === 'maxTokens' ? 1 : 0.1} value={session.params[key] ?? ''}
                    onChange={e => update({ params: { ...session.params, [key]: e.target.value ? Number(e.target.value) : undefined } })} />
                </label>)}
              </div>
            </details>
            {!error && <small>{saving ? d.saving : d.saved}</small>}
          </>}
        </div>
        <div className="v2-actions">
          <strong>{d.actor}</strong>
          {assets.filter(a => a.enabledByDefault || shot?.selectedAssetIds.includes(a.id)).map(a =>
            <span key={a.id}>
              {a.mediaKind === 'image' && <DirectorImage src={lab.file(a.id)} alt={a.label} />}
              <label>
                <input type="checkbox" disabled={!shot || active} checked={shot?.selectedAssetIds.includes(a.id) ?? a.slotRole !== 'other'}
                  onChange={e => shot && patch({ selectedAssetIds: e.target.checked ? [...shot.selectedAssetIds, a.id]
                    : shot.selectedAssetIds.filter(id => id !== a.id) })} />
                {t.lab[a.slotRole]}</label>
            </span>)}
        </div>
        {!shot || !detail || !session ? <p>{d.start} · {poses.length} {t.actions.poses} · {loras.length} LoRA</p> :
          <fieldset className="rated-columns" disabled={active}>
            <DirectorChat key={session.sessionId} messages={detail.messages} poses={poses} openTrace={openTrace}
              onPin={pose => update({ title: pose.nameZh })}
              waiting={busy === 'chat'} send={(message, pose, angle) => perform('chat', async () => {
                const reply = await director.chat(session.sessionId, message, pose, angle);
                touch(session.sessionId, reply.assistantMessage.createdAt);
                setDetail({ ...detail, messages: [...detail.messages, reply.userMessage, reply.assistantMessage] });
                if (reply.shotScript && !reply.assistantMessage.recommendations.length) {
                  const saved = await director.save({ ...shot, shotScript: reply.shotScript });
                  setDetail(prev => prev && { ...prev, shots: [saved] });
                }
              })}
              adopt={(pose, rec) => {
                const choices = groupDirectorLoras(loras, pose).linked;
                const item = choices.find(a => a.installStatus === 'installed' && rec.suggestedLoras.includes(a.id))
                  ?? choices.find(a => a.installStatus === 'installed') ?? choices.find(a => rec.suggestedLoras.includes(a.id)) ?? choices[0];
                patch({ poseId: pose.poseId, poseImageId: rec.imageId ?? null, loraId: item?.id ?? null,
                  loraStrength: item?.defaultStrength ?? 0.8, shotScript: rec.shotDraft ?? shot.shotScript,
                  ref2vaPrompt: '', ref2vaPromptZh: '', translateTraceId: null, expandTraceId: null });
              }} />
            <DirectorPipeline key={shot.shotId} shot={shot} patch={patch} assets={assets} poses={poses} pose={poses.find(p => p.poseId === shot.poseId)}
              refresh={() => lab.loras().then(rows => setCatalog(prev => prev && { ...prev, loras: rows })).catch(fail)}
              loras={loras} openTrace={openTrace} run={detail.run} setRun={setRun} fail={fail}
              waiting={busy === 'expand'} translating={busy === 'translate'}
              translate={() => perform('translate', async () => {
                const result = await director.translate(shot.shotId, shot.ref2vaPromptZh);
                touch(session.sessionId, result.shot.updatedAt);
                setDetail({ ...detail, shots: [result.shot] });
                if (result.status !== 'ok') setError(result.upstreamError?.message || t.fail);
              })}
              expand={() => perform('expand', async () => {
                const result = await director.expand(shot.shotId);
                touch(session.sessionId, result.shot.updatedAt);
                setDetail({ ...detail, shots: [result.shot] });
                if (result.translationWarning) setError(d.warning + ' ' + result.translationWarning);
                if (result.status !== 'ok') setError([result.httpStatus, result.upstreamError?.message, t.lab.manual].join(' · '));
              })}
              render={() => perform('render', async () => {
                const result = await director.render(shot.shotId);
                touch(session.sessionId, result.shot.updatedAt);
                setDetail({ ...detail, shots: [result.shot], run: result.run });
              })} />
          </fieldset>}
        </>}
      </fieldset>
    </fieldset>
  </div>;
}
