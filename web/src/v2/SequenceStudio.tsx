import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { phases, sequenceImages, usesPrevLastFrame, type DirectorDetail, type DirectorShot, type StoryBible } from '@shared/v2/director-studio';
import type { Lora, ReferenceAsset } from '@shared/v2/lab';
import type { ActionPose } from '@shared/v2/actions';
import { qualityKeys, qualityPresets, type QualityPreset } from '@shared/v2/quality';
import { director } from '../api/director';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';
import { DirectorImage } from './DirectorImage';
import { DirectorPipeline } from './DirectorPipeline';

const stages = new Map<string, 'planning' | 'expanding' | 'rendering' | 'stitching'>([
  ['sequence/plan', 'planning'], ['sequence/expand', 'expanding'],
  ['sequence/render', 'rendering'], ['sequence/stitch', 'stitching'],
]);

const notes = ['castNotes','wardrobeProgression','sceneDescription','lightingStyle','cameraStyle','soundscapeTone'] as const;

function SequenceProgress({ start, label, count, total, completed, cancel }: {
  start: number; label: string; count?: number; total: number; completed?: number; cancel?: React.ReactNode;
}) {
  const d = useI18n().v2.rated;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <div className="sequence-progress" role="status">
    <strong>{label} {count != null && <span>{count} / {total}</span>}</strong>
    <div className="v2-actions"><span role="timer">{d.elapsed}{Math.max(0, Math.floor((now - start) / 1000))}s</span>{cancel}</div>
    <progress aria-label={label} max={total} value={completed || undefined} />
  </div>;
}

function SequenceError({ message, openTrace }: { message: string; openTrace: (id: string) => void }) {
  const d = useI18n().v2.rated;
  const trace = message.match(/·\s*([\w-]+)\s*$/)?.[1];
  return <div role="alert" className="v2-fail sequence-error">
    {message}
    {trace && <Button variant="secondary" onClick={() => openTrace(trace)}>{d.viewTrace}</Button>}
  </div>;
}

export function SequenceStudio({ error, model, detail, assets, poses, loras, openTrace, fail, running, locked, saving, refresh, edit, execute }: {
  error: string; model: string; detail: DirectorDetail; assets: ReferenceAsset[]; poses: ActionPose[]; loras: Lora[];
  openTrace: (id: string) => void; fail: (error: Error) => void; running: boolean; locked: boolean; saving: boolean;
  refresh: () => void; edit: (s: DirectorShot) => void; execute: (fn: () => Promise<DirectorDetail>) => Promise<boolean>;
}) {
  const t = useI18n().v2;
  const d = t.rated;
  const { session, shots, runsByShotId, sequenceProgress: progress } = detail;
  const id = session.sessionId;
  const [bible, setBible] = useState(session.storyBible);
  const [preset, setPreset] = useState<QualityPreset>(shots[0].qualityPreset);
  function changeQuality(value: QualityPreset) {
    setPreset(value);
    void execute(() => director.quality(id, value)).then(ok => {
      if (!ok) setPreset(shots[0].qualityPreset);
    });
  }
  const [autoInstall, setAuto] = useState(false);
  const [translating, setTranslating] = useState('');
  const [planTrace, setPlanTrace] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmation, setConfirmation] = useState<{ text: string; run: () => void }>();
  function confirmAction(text: string, run: () => void) {
    setConfirmation({ text, run });
    dialog.current?.showModal();
  }
  const [pending, setPending] = useState<{ label: string; start: number; count?: number; cancellable: boolean }>();
  const [location, setLocation] = useState('batch');
  const busy = pending || running;
  const requested = useRef(false);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    if (!busy) {
      requested.current = false;
      setCancelling(false);
    }
  }, [busy]);
  function cancel() {
    requested.current = true;
    setCancelling(true);
    if (!pending) void execute(() => director.action(id, 'sequence/cancel')).then(ok => {
      if (!ok) setCancelling(false);
    });
  }
  const cancellable = pending ? pending.cancellable : ['expanding','rendering'].includes(session.sequenceStatus);
  const cancelButton = cancellable && <Button disabled={cancelling} onClick={cancel}>
    {cancelling ? d.cancelling : d.cancel}
  </Button>;
  const failure = error || session.sequenceError;
  const local = location === 'plan' || shots.some(s => s.shotId === location);
  const placement = local && (!running || pending) ? location : 'batch';
  const current = Math.min(progress.totalCount, progress.completedCount + Number(!!progress.activeShotId));
  const feedback = busy ? <SequenceProgress cancel={cancelButton}
    start={pending?.start ?? Date.parse(progress.startedAt ?? session.updatedAt)}
    label={pending?.label ?? d[progress.phase]}
    count={pending ? pending.count : current} completed={running ? progress.completedCount : undefined}
    total={running ? progress.totalCount || shots.length : shots.length} />
    : failure && <SequenceError message={failure} openTrace={openTrace} />;
  function update(patch: Partial<StoryBible>) {
    setBible({ ...bible, ...patch });
  }
  function action(path: string, body = {}, confirmation?: string) {
    if (confirmation) return confirmAction(confirmation, () => action(path, body));
    const shot = shots.find(s => path === 'shots/' + s.shotId + '/continuity-polish');
    const stage = shot ? 'polishing' : stages.get(path);
    if (stage) {
      setLocation(shot?.shotId ?? (path === 'sequence/plan' ? 'plan' : 'batch'));
      setPending({ cancellable: stage === 'expanding' || stage === 'rendering', label: d[stage],
        start: Date.now(), count: stage === 'planning' ? undefined : shot?.shotIndex ?? 0 });
    }
    void execute(async () => {
      if (path === 'sequence/expand' || path === 'sequence/render' || path.endsWith('continuity-polish')) {
        const saved = await director.mode(id, 'sequence', bible);
        if (requested.current) return saved;
      }
      const next = await director.action(id, path, body);
      if (requested.current) return director.action(id, 'sequence/cancel');
      if (path === 'sequence/plan') {
        setBible(next.session.storyBible);
        setPlanTrace(next.traceId ?? '');
      }
      return next;
    }).finally(() => setPending(undefined));
  }
  function move(index: number, by: number) {
    const shotIds = shots.map(s => s.shotId);
    [shotIds[index], shotIds[index + by]] = [shotIds[index + by], shotIds[index]];
    action('shots/reorder', { shotIds });
  }
  const video = director.video(id) + '?v=' + encodeURIComponent(session.stitchedUpdatedAt ?? '');
  return <div className="rated-sequence">
    {createPortal(<dialog ref={dialog} className="v2-batch" aria-label={d.sequence}
      onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation(); }}>
      <h2>{d.sequence}</h2>
      <p>{confirmation?.text} · {confirmation?.text === d.confirmGPU ? 'H3' : model}</p>
      <div className="v2-actions">
        <Button variant="secondary" onClick={() => dialog.current?.close()}>{t.cards.cancel}</Button>
        <Button data-confirm="" onClick={() => { dialog.current?.close(); confirmation?.run(); }}>{t.cards.confirm}</Button>
      </div>
    </dialog>, document.body)}
    <div className="v2-actions" role="status">
      <strong>{shots.length} {d.total} {shots.reduce((n, s) => n + s.durationSec, 0)}s</strong>
      {cancelButton || <small>{saving ? d.saving : d[session.sequenceStatus]}</small>}
    </div>
    <fieldset disabled={locked || running}>
      <section>
        <label>{d.premise}<textarea name="premise" rows={3} value={bible.premise}
          onChange={e => update({ premise: e.target.value })} /></label>
        <div className="v2-fields">
          <label>{d.target}<input type="number" min="10" max="180" value={bible.targetDurationSec || ''}
            onChange={e => update({ targetDurationSec: Number(e.target.value) })} /></label>
          <label>LoRA<select value={bible.loraPoolPolicy}
            onChange={e => update({ loraPoolPolicy: e.target.value as StoryBible['loraPoolPolicy'] })}>
            {(['curated_first','installed_only','all_active'] as const).map(key => <option key={key} value={key}>{d[key]}</option>)}
          </select></label>
          <label>{t.qualityPreset}<select data-sequence="quality" value={preset} onChange={e => changeQuality(e.target.value as QualityPreset)}>
            {qualityKeys.map(key => <option key={key} value={key}>{t.qualities[key]} · {qualityPresets[key].width}×{qualityPresets[key].height}</option>)}
          </select></label>
          <label>{d.scene}<select value={bible.sceneAssetId ?? ''} onChange={e => update({ sceneAssetId: e.target.value || null })}>
            <option value="">—</option>
            {assets.filter(a => a.mediaKind === 'image' && !shots[0].selectedAssetIds.includes(a.id)).map(a =>
              <option key={a.id} value={a.id}>{a.label}</option>)}
          </select></label>
        </div>
        <div className="v2-actions">
          {bible.sceneAssetId && <DirectorImage src={lab.file(bible.sceneAssetId)} alt={d.scene} />}
          <Button data-sequence="plan" disabled={!bible.premise.trim() || bible.targetDurationSec < 10 || bible.targetDurationSec > 180}
            onClick={() => action('sequence/plan', { ...bible, qualityPreset: preset }, d.confirmPlan)}>{d.plan}</Button>
          {planTrace && <Button variant="ghost" onClick={() => openTrace(planTrace)}>{t.logs}</Button>}
        </div>
        {placement === 'plan' && feedback}
      </section>
      <section>
        <h3>{d.bible}</h3>
        <div className="v2-fields">{notes.map(key => <label key={key}>{d[key]}
          <textarea rows={2} value={bible[key]} onChange={e => update({ [key]: e.target.value })} /></label>)}</div>
        <div><Button variant="secondary" onClick={() => execute(() => director.mode(id, 'sequence', bible))}>{t.lab.save}</Button></div>
      </section>
      <div className="v2-actions">
        <Button data-sequence="expand" onClick={() => action('sequence/expand', { force: true }, d.confirmAI)}>{d.batch}</Button>
        <label><input type="checkbox" checked={autoInstall} onChange={e => setAuto(e.target.checked)} /> {d.auto}</label>
        <Button data-sequence="render" onClick={() => action('sequence/render', { autoInstall, qualityPreset: preset }, d.confirmGPU)}>{d.chain}</Button>
        <Button data-sequence="stitch" variant="secondary" disabled={!shots.some(({ shotId }) =>
          runsByShotId[shotId]?.status === 'succeeded' && runsByShotId[shotId].outputVideoPath)}
          onClick={() => action('sequence/stitch')}>{d.stitch}</Button>
      </div>
    </fieldset>
    {placement === 'batch' && feedback}
    <fieldset disabled={locked || running}>
      {session.stitchedVideoPath && <section><video data-sequence="final" controls preload="metadata" src={video} />
        <a href={video} download="final.mp4">{d.download}</a></section>}
      {shots.map((s,i) => {
        const prev = shots[i - 1];
        const linked = usesPrevLastFrame(s.continuityMode);
        const first = s.continuityMode === 'prev_last_frame_first';
        const previousRun = prev && runsByShotId[prev.shotId];
        const count = sequenceImages(assets.filter(a => s.selectedAssetIds.includes(a.id)),
          assets.find(a => a.id === bible.sceneAssetId), Number(!!s.poseImageId) + Number(linked)).length;
        const frameTag = linked ? '<Picture ' + (count + 1) + '>' : '';
        const patch = (data: Partial<DirectorShot>) => {
          const next = { ...s, ...data, status: 'draft' as DirectorShot['status'] };
          if (next.loraId !== s.loraId) next.customTriggerWords = loras.find(a => a.id === next.loraId)?.triggerWords ?? null;
          if (next.ref2vaPromptZh !== s.ref2vaPromptZh) next.ref2vaZhDirty = !!next.ref2vaPromptZh.trim();
          next.status = next.ref2vaPrompt ? 'ref2va_ready' : next.shotScript ? 'script_ready' : 'draft';
          edit(next);
        };
        return <article key={s.shotId} data-shot={s.shotIndex}>
          <div className="v2-actions">
            <strong>{d.shot} #{s.shotIndex}</strong>
            <input aria-label={d.shot} value={s.title} onChange={e => patch({ title: e.target.value })} />
            <select aria-label={d.phase} value={s.phase} onChange={e => patch({ phase: e.target.value as DirectorShot['phase'] })}>
              {phases.map(key => <option key={key} value={key}>{d[key]}</option>)}
            </select>
            <select aria-label={t.durationSec} value={s.durationSec} onChange={e => patch({ durationSec: Number(e.target.value) })}>
              {Array.from({ length: 11 }, (_,n) => <option key={n} value={n + 5}>{n + 5}s</option>)}
            </select>
            <strong>{progress.activeShotId === s.shotId ? d[progress.phase] : d[s.status]}</strong>
            <Button variant="ghost" disabled={!i} onClick={() => move(i,-1)}>{d.up}</Button>
            <Button variant="ghost" disabled={i === shots.length - 1} onClick={() => move(i,1)}>{d.down}</Button>
            <Button variant="ghost" disabled={shots.length === 1} onClick={() => {
              if (window.confirm(d.remove)) void execute(() => director.deleteShot(id, s.shotId));
            }}>{t.lab.remove}</Button>
          </div>
          {s.error && s.error !== failure && <SequenceError message={s.error} openTrace={openTrace} />}
          {prev && <div className="v2-actions">
            <label>{d.continuity}
              <select data-sequence="continuity" value={s.continuityMode}
                onChange={e => patch({ continuityMode: e.target.value as DirectorShot['continuityMode'] })}>
                <option value="none">{d.independent}</option>
                <option value="prev_last_frame">{d.softFrame}</option>
                <option value="prev_last_frame_first">{d.lockedFrame}</option>
              </select>
            </label>
            {first ? <small>{d.lockedHint}</small> : frameTag}
            {first && loras.find(a => a.id === s.loraId)?.quality?.pipelineFit === 'ref2va' && <small>{d.lockedWarning}</small>}
            {linked && <>
              {s.continuityFramePath && <DirectorImage src={director.frame(s.continuityFramePath) + '?v=' + s.continuityFrameOffsetSec} alt={d.inherit} />}
              <select value={s.continuityFrameOffsetSec} onChange={e => patch({ continuityFrameOffsetSec: Number(e.target.value) })}>
                {[0.15,0.5,1].map(n => <option key={n} value={n}>{n}s</option>)}
              </select>
              <Button variant="secondary" disabled={previousRun?.status !== 'succeeded' || !previousRun.outputVideoPath} onClick={() =>
                action('shots/' + prev.shotId + '/extract-last-frame', { offsetFromEndSec: s.continuityFrameOffsetSec })}>{d.extract}</Button>
              {s.continuityStale && <strong className="v2-fail">{d.stale}</strong>}
              {!first && <Button data-sequence="polish" disabled={!s.continuityFramePath || !s.ref2vaPrompt || !s.ref2vaPromptZh} onClick={() =>
                action('shots/' + s.shotId + '/continuity-polish', {}, d.confirmPolish)}>{d.polish}</Button>}
              {s.polishTraceId && <Button variant="ghost" onClick={() => openTrace(s.polishTraceId!)}>{t.logs}</Button>}
            </>}
          </div>}
          {placement === s.shotId && feedback}
          <label>{d.transition}<textarea rows={2} value={s.transitionNote} onChange={e => patch({ transitionNote: e.target.value })} /></label>
          <DirectorPipeline shot={s} patch={patch} assets={assets} poses={poses} pose={poses.find(p => p.poseId === s.poseId)}
            loras={loras} refresh={refresh} openTrace={openTrace} fail={fail} run={runsByShotId[s.shotId] ?? null}
            setRun={() => execute(() => director.get(id))} sequence={{ scene: bible.sceneAssetId, frameTag }}
            waiting={false} translating={translating === s.shotId} expand={() => action('sequence/expand', { shotIds: [s.shotId], force: true }, d.confirmAI)}
            translate={() => confirmAction(d.confirmAI, () => {
              setLocation(s.shotId);
              setTranslating(s.shotId);
              void execute(async () => {
                const result = await director.translate(s.shotId, s.ref2vaPromptZh);
                if (result.status !== 'ok') throw new Error(result.upstreamError?.message || t.fail);
                return director.get(id);
              }).finally(() => setTranslating(''));
            })}
            render={() => action('sequence/render', { shotIds: [s.shotId], skipDone: false }, d.confirmGPU)} />
        </article>;
      })}
      <Button variant="secondary" onClick={() => action('shots')}>{d.add}</Button>
    </fieldset>
  </div>;
}
