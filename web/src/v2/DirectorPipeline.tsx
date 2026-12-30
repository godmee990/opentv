import { DirectorCard } from './PerformanceCard';
import { qualityLabel } from './LoraQuality';
import { OutputQuality } from './OutputQuality';
import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { ActionPose } from '@shared/v2/actions';
import { groupDirectorLoras, sequenceImages, type DirectorShot } from '@shared/v2/director-studio';
import { buildRef2vaManifest, type Lora, type LoraRun, type ReferenceAsset } from '@shared/v2/lab';
import { useI18n } from '../store/useI18n';
import { lab } from '../api/lab';
import { actions } from '../api/actions';
import { DirectorImage } from './DirectorImage';
import { Angles, Waiting } from './DirectorChat';
import { DownloadProgress, useTransfers } from './LabInstall';
import { LabHistory } from './LabHistory';

export function DirectorPipeline({ sequence, shot: s, patch, assets, pose, poses, loras, refresh, openTrace, expand, render,
  run, setRun, fail, waiting, translating, translate }: {
  sequence?: { scene: string | null; frameTag: string };
  translating: boolean; translate: () => void;
  shot: DirectorShot; patch: (data: Partial<DirectorShot>) => void; assets: ReferenceAsset[];
  refresh: () => void; poses: ActionPose[]; pose?: ActionPose; loras: Lora[]; openTrace: (id: string) => void; expand: () => void; render: () => void;
  run: LoraRun | null; setRun: (run: LoraRun | null) => void; fail: (e: Error) => void; waiting: boolean;
}) {
  const t = useI18n().v2;
  const d = t.rated;
  const l = t.lab;
  const item = loras.find(a => a.id === s.loraId);
  const { transfers, install } = useTransfers(item, fail, refresh);
  const status = item && (transfers[item.id]?.status ?? item.installStatus ?? 'not_installed');
  const blocked = !!s.loraId && status !== 'installed';
  const { linked, others } = groupDirectorLoras(loras, pose, transfers);
  const [review, setReview] = useState(true);
  const previousTrace = useRef(s.translateTraceId);
  const [translated, setTranslated] = useState(false);
  useEffect(() => {
    const changed = previousTrace.current !== s.translateTraceId;
    previousTrace.current = s.translateTraceId;
    setTranslated(changed && !!s.translateTraceId && !s.ref2vaZhDirty);
    if (!changed) return;
    const timer = setTimeout(() => setTranslated(false), 3500);
    return () => clearTimeout(timer);
  }, [s.translateTraceId, s.ref2vaZhDirty]);
  const options = (items: Lora[]) => items.map(a => <option key={a.id} value={a.id}>
    {l.badges[transfers[a.id]?.status ?? a.installStatus ?? 'not_installed']} · {qualityLabel(a.quality)} {a.rating && l[a.rating]} {a.displayName}
  </option>);
  const chosen = s.selectedAssetIds.flatMap(id => assets.filter(a => a.id === id));
  const scene = assets.find(a => a.id === sequence?.scene);
  const angle = s.poseImageId;
  const refs = buildRef2vaManifest(sequence
    ? sequenceImages(chosen, scene, Number(!!angle) + Number(!!sequence.frameTag)) : chosen);
  const poseTag = '<Picture ' + (refs.filter(a => a.kind === 'image').length + (sequence?.frameTag ? 2 : 1)) + '>';
  const missing = s.continuityMode !== 'prev_last_frame_first' && chosen.length !== s.selectedAssetIds.length;
  const manifest = refs.map(a => a.refTag + ' ' + a.label);
  if (sequence?.frameTag) manifest.push(sequence.frameTag + " " + d.inherit);
  if (angle) manifest.push(poseTag + ' ' + angle);
  return <div className="rated-pipeline">
    <section>
      <h3>1 · {d.bind}</h3>
      <div className="v2-actions">
        {refs.map(a => <span key={a.id}>{a.kind === 'image' && <DirectorImage src={lab.file(a.id)} alt={a.label} />} {a.refTag}</span>)}
        {angle && <span><DirectorImage src={actions.image(angle)} thumb={actions.image(angle, true)} alt={d.pose} /> {poseTag}</span>}
      </div>
      <label>{d.pick}
        <select name="poseId" value={s.poseId ?? ''} onChange={event =>
          patch({ poseId: event.target.value || null, poseImageId: null })}>
          <option value="">{d.noPose}</option>
          {poses.map(p => <option key={p.poseId} value={p.poseId}>{p.nameZh} · {p.englishTitle}</option>)}
        </select>
      </label>
      {pose && <>
        <div className="v2-actions">{pose.nameZh} · {pose.englishTitle}
          <Button variant="ghost" onClick={() => patch({ poseId: null, poseImageId: null })}>{d.clear}</Button>
        </div>
        <Angles pose={pose} selected={angle} pick={poseImageId => patch({ poseImageId })} />
      </>}
      <div className="v2-fields">
        <label>LoRA · {loras.length}
          <select value={s.loraId ?? ''} onChange={e => {
            const next = loras.find(a => a.id === e.target.value);
            patch({ loraId: next?.id ?? null, loraStrength: next?.defaultStrength ?? 0.8 });
          }}>
            <option value="">{d.none}</option>
            <optgroup label={d.linked + ' (' + linked.length + ')'}>{options(linked)}</optgroup>
            <optgroup label={d.others + ' (' + others.length + ')'}>{options(others)}</optgroup>
          </select>
        </label>
        <label>{t.loraStrength}<input type="number" min="-2" max="2" step="0.05" value={s.loraStrength}
          onChange={e => patch({ loraStrength: Number(e.target.value) })} /></label>
      </div>
      <div className="v2-actions">
        {status && <strong className={status === 'downloading' ? '' : blocked ? 'v2-fail' : 'v2-pass'}>{l.badges[status]}</strong>}
        {blocked && item && <Button variant="secondary" disabled={status === 'downloading'}
          onClick={() => install(item.id).catch(fail)}>{status === 'failed' ? l.retryInstall : l.install}</Button>}
        <label><input type="checkbox" checked={s.includeTriggerWords}
          onChange={e => patch({ includeTriggerWords: e.target.checked })} /> {l.includeTriggerWords}</label>
      </div>
      {item && <DirectorCard key={item.id} item={item} enabled={s.useLoraCard} toggle={useLoraCard => patch({ useLoraCard })}
        fail={fail} refresh={refresh} openTrace={openTrace} />}
      {item && <DownloadProgress transfer={transfers[item.id]} />}
      {item && transfers[item.id]?.error && <p role="alert">{transfers[item.id].error}</p>}
    </section>
    <section>
      <h3>2 · {d.script}</h3>
      <textarea data-director="script" rows={4} value={s.shotScript} aria-label={d.script}
        onChange={e => patch({ shotScript: e.target.value })} />
      {s.includeTriggerWords && item && <label className="v2-fields">{d.triggers}
        <input data-director="triggers" value={s.customTriggerWords ?? item.triggerWords}
          onChange={e => patch({ customTriggerWords: e.target.value })} />
      </label>}
    </section>
    <section>
      <h3>3 · {d.expand}</h3>
      <div className="v2-actions">
        <select value={s.jobType} aria-label={l.job}
          onChange={e => patch({ jobType: e.target.value === 'standard' ? 'standard' : 'replacement' })}>
          <option value="standard">{l.standard}</option><option value="replacement">{l.replacement}</option>
        </select>
        <Button data-director="expand" disabled={!s.shotScript.trim() || missing} onClick={() => { setReview(true); expand(); }}>{d.generate}</Button>
        {waiting && <Waiting />}
        {s.expandTraceId && <Button variant="ghost" data-director="expand-trace"
          onClick={() => openTrace(s.expandTraceId!)}>{t.logs} · {s.expandTraceId.slice(0, 8)}</Button>}
      </div>
      <small>{l.hint}</small>
      <div className="v2-actions">
        <Button variant="ghost" data-director="zh" aria-pressed={review} onClick={() => setReview(true)}>{d.review}</Button>
        <Button variant="ghost" data-director="en" aria-pressed={!review} onClick={() => setReview(false)}>{d.submission}</Button>
      </div>
      {review ? <>
        <textarea data-director="prompt-zh" rows={8} aria-label={d.review} value={s.ref2vaPromptZh}
          onChange={e => patch({ ref2vaPromptZh: e.target.value })} />
        {s.ref2vaZhDirty && <small role="status">{d.dirty}</small>}
        <div className="v2-actions">
          <Button data-director="translate" disabled={!s.ref2vaPromptZh.trim()} onClick={translate}>{d.translate}</Button>
          {translating ? <Waiting /> : translated && <small role="status">{d.translated}</small>}
          {s.translateTraceId && <Button variant="ghost" data-director="translate-trace" title={s.translateTraceId}
            onClick={() => openTrace(s.translateTraceId!)}>{d.translation} · {s.translateTraceId.slice(0, 8)}</Button>}
        </div>
      </> : <label>{d.final}
        <textarea data-director="prompt" rows={8} placeholder={l.manual}
          value={s.ref2vaPrompt} onChange={e => patch({ ref2vaPrompt: e.target.value })} />
      </label>}
    </section>
    <section>
      <h3>4 · {d.confirm}</h3>
      <div className="v2-fields v2-numbers">
        <label>{t.seed}<input type="number" min="0" placeholder={l.random} value={s.seed ?? ''}
          onChange={e => patch({ seed: e.target.value ? Number(e.target.value) : null })} /></label>
        <OutputQuality hideDuration={!!sequence} value={s} patch={patch} />
      </div>
      <label><input type="checkbox" checked={s.seed !== null} onChange={e =>
        patch({ seed: e.target.checked ? run?.seed ?? Math.floor(Math.random() * 2147483647) : null })} /> {l.lock}</label>
      <small>{s.continuityMode === 'prev_last_frame_first' ? d.lockedSummary : manifest.join(' · ')}</small>
      <div>{item ? (item.installedFileName ?? item.fileName) + ' × ' + s.loraStrength : d.none}
        {status && <strong className={blocked ? 'v2-fail' : 'v2-pass'}> · {l.badges[status]}</strong>} · prompt_provider: none</div>
      {s.ref2vaPromptZh.trim() && !s.ref2vaPrompt.trim() ? <small className="v2-fail">{d.first}</small>
        : s.ref2vaZhDirty && <small>{d.dirty}</small>}
      {(blocked || missing || (!s.ref2vaPrompt.trim() && !s.ref2vaPromptZh.trim())) &&
        <small className="v2-fail">{missing ? l.missing : blocked ? l.not_installed : d.missing}</small>}
      <Button data-director="render" disabled={blocked || missing || !s.ref2vaPrompt.trim()} onClick={render}>{sequence ? d.standalone : d.render}</Button>
      {run && <LabHistory runs={[run]} openTrace={openTrace} fail={fail} update={setRun}
        reuse={(r, draft) => patch(draft ? { shotScript: r.userDraft } : { ref2vaPrompt: r.finalPrompt, seed: r.seed })}
        deleteRun={id => lab.deleteRun(id).then(() => setRun(null)).catch(fail)} />}
    </section>
  </div>;
}
