import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { fitsRef2VA, tierRank } from '@shared/v2/lora-quality';
import { qualityLabel } from './LoraQuality';
import { matchesAction, type ActionPose } from '@shared/v2/actions';
import type { DirectorMessage, Recommendation } from '@shared/v2/director-studio';
import { DirectorImage } from './DirectorImage';
import { actions } from '../api/actions';
import { useI18n } from '../store/useI18n';

export function Waiting() {
  const t = useI18n().v2.lab;
  const [start] = useState(Date.now);
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return <span role="status">{t.waiting} {((now - start) / 1000).toFixed(1)}s</span>;
}

export function Angles({ pose, selected, pick }: {
  pose: ActionPose; selected?: string | null; pick: (id: string) => void;
}) {
  return <div className="v2-actions">
    {pose.images.filter(i => i.downloadStatus === 'downloaded').map(i =>
      <DirectorImage key={i.imageId} src={actions.image(i.imageId)} thumb={actions.image(i.imageId, true)}
        alt={i.angleZh + ' · ' + i.angleEn} selected={selected === i.imageId} pick={() => pick(i.imageId)} />)}
  </div>;
}

function BoundLoras({ bindings }: Pick<ActionPose, 'bindings'>) {
  const t = useI18n().v2;
  const best = bindings.toSorted((a, b) => tierRank(a.quality) - tierRank(b.quality))[0]?.quality;
  const curated = bindings.filter(b => tierRank(b.quality) < 2).length;
  const compatible = bindings.filter(b => fitsRef2VA(b.quality?.pipelineFit)).length;
  const installed = bindings.filter(b => b.installStatus === 'installed').length;
  return <details className="rated-bindings">
    <summary>{t.rated.bound} · {bindings.length}
      {best && <b>[{best.qualityTier}]</b>}
      {curated > 0 && <b>S/A · {curated}</b>}
      {compatible > 0 && <b>Ref2VA · {compatible}</b>}
      <b className={installed ? 'v2-pass' : ''}>{installed} {t.lab.badges.installed}</b>
    </summary>
    {bindings.map(b => <div key={b.loraId}>
      <b>{qualityLabel(b.quality)}</b>
      <b className={b.installStatus === 'installed' ? 'v2-pass' : ''}>{t.lab.badges[b.installStatus ?? 'not_installed']}</b>
      <b>{t.actions[b.matchSource]} · {b.matchScore}/100</b> {b.displayName}
    </div>)}
  </details>;
}

export function DirectorChat({ poses, messages, openTrace, send, adopt, onPin, waiting }: {
  poses: ActionPose[]; messages: DirectorMessage[]; openTrace: (id: string) => void; waiting: boolean;
  send: (message: string, pose?: string, angle?: string) => Promise<boolean>;
  onPin: (pose: ActionPose) => void;
  adopt: (pose: ActionPose, rec: Recommendation) => void;
}) {
  const t = useI18n().v2;
  const d = t.rated;
  const [text, setText] = useState('');
  const [pin, setPin] = useState<{ pose: ActionPose; angle: string }>();
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = transcript.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);
  return <section className="rated-chat">
    <h3>{d.chat} · {poses.length} {t.actions.poses}</h3>
    <div className="rated-transcript" ref={transcript} aria-live="polite">
      {!messages.length && <p>{d.empty}</p>}
      {messages.map(m => <article key={m.messageId}>
        <strong>{m.role === 'user' ? d.you : d.chat}</strong>
        {m.traceId && <Button variant="ghost" title={m.traceId} data-director="trace"
          onClick={() => openTrace(m.traceId!)}>{t.logs} · {m.traceId.slice(0, 8)}</Button>}
        <p>{m.content}</p>
        {m.recommendations.map((rec, index) => {
          const pose = poses.find(p => p.poseId === rec.poseId);
          if (!pose) return null;
          const image = pose.images.find(i => i.imageId === rec.imageId && i.downloadStatus === 'downloaded')
            ?? pose.images.find(i => i.downloadStatus === 'downloaded');
          return <section key={index}>
            <div className="v2-actions">
              {image && <DirectorImage src={actions.image(image.imageId)} thumb={actions.image(image.imageId, true)} alt={image.angleEn} />}
              <strong>{pose.nameZh} · {pose.englishTitle}</strong>
            </div>
            <small>{pose.categoryZh} · {pose.englishCategory}</small>
            <p>{rec.reason}</p>
            <BoundLoras bindings={pose.bindings} />
            <Button data-director="adopt" onClick={() => adopt(pose, { ...rec, imageId: image?.imageId })}>{d.adopt}</Button>
          </section>;
        })}
      </article>)}
    </div>
    {pin && <div className="v2-actions">
      <DirectorImage src={actions.image(pin.angle)} thumb={actions.image(pin.angle, true)} alt={pin.angle} />
      <Button variant="secondary" onClick={() => setPin(undefined)}>{pin.pose.nameZh} · {d.clear}</Button>
    </div>}
    <textarea rows={3} placeholder={d.brief} value={text} onChange={e => setText(e.target.value)} />
    <div className="v2-actions">
      <Button variant="secondary" onClick={() => dialog.current?.showModal()}>{d.pick}</Button>
      <Button data-director="send" disabled={!text.trim()} onClick={async () => {
        if (await send(text, pin?.pose.poseId, pin?.angle)) {
          setText('');
          setPin(undefined);
        }
      }}>{d.send}</Button>
      {waiting && <Waiting />}
    </div>
    <dialog ref={dialog} className="rated-picker"
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
      <div className="v2-actions">
        <select value={category} onChange={e => setCategory(e.target.value)} aria-label={t.lab.category}>
          <option value="">{t.actions.all}</option>
          {[...new Map(poses.map(p => [p.categoryZh, p.englishCategory]))].map(([key, value]) =>
            <option key={key} value={key}>{key} · {value}</option>)}
        </select>
        <input type="search" placeholder={t.actions.search} value={query} onChange={e => setQuery(e.target.value)} />
        <Button variant="ghost" onClick={() => dialog.current?.close()}>{d.close}</Button>
      </div>
      {poses.filter(p => (!category || category === p.categoryZh) && matchesAction(p, query)).map(pose =>
        <section key={pose.poseId}>
          <strong>{pose.nameZh} · {pose.englishTitle}</strong>
          <Angles pose={pose} pick={angle => {
            setPin({ pose, angle });
            onPin(pose);
            dialog.current?.close();
          }} />
        </section>)}
    </dialog>
  </section>;
}
