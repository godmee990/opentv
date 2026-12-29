import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { Batch, BatchItem } from '@shared/v2/batch-eval';
import type { Lora } from '@shared/v2/lab';
import { batches } from '../api/batch';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';
import { qualityLabel } from './LoraQuality';
import { DeleteLoras } from './DeleteLoras';

const grades = ['excellent', 'good', 'normal', 'rejected'] as const;

function Preview({ item }: { item: BatchItem }) {
  const t = useI18n().v2;
  const [video, setVideo] = useState(!item.frames.length);
  const [frame, setFrame] = useState('');
  const lightbox = useRef<HTMLDialogElement>(null);
  if (!item.runId) return null;
  const id = item.runId;
  return <>
    {video ? <video muted loop autoPlay playsInline controls src={batches.video(id)} /> :
      <div className="eval-strip">{item.frames.map((key, index) => {
        const src = batches.frame(id, index);
        return <Button key={key} variant="ghost" onClick={() => { setFrame(src); lightbox.current?.showModal(); }}>
          <img src={src} alt={String(index + 1)} />
        </Button>;
      })}</div>}
    {item.frames.length ? <Button size="sm" variant="ghost" onClick={() => setVideo(!video)}>
      {video ? t.batch.strip : t.batch.video}</Button> : <small>{t.batch.noFrames}</small>}
    <dialog className="v2-batch eval-lightbox" ref={lightbox}>
      <div className="v2-actions"><Button variant="secondary" onClick={() => lightbox.current?.close()}>{t.close}</Button></div>
      {frame && <img src={frame} alt={item.loraFileName} />}
    </dialog>
  </>;
}

export function BatchGrid({ batch, items, refresh, update, openTrace, fail }: {
  batch?: Batch; items: Lora[]; refresh: () => Promise<void>; update: (lora: Lora) => void;
  openTrace: (id: string) => void; fail: (e: Error) => void;
}) {
  const t = useI18n().v2;
  const [filter, setFilter] = useState('all');
  const [active, setActive] = useState('');
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLElement>(null);
  const byId = new Map(items.map(i => [i.id, i]));
  const cards = batch?.items.filter(i => i.status === 'succeeded' &&
    (filter === 'all' || (byId.get(i.loraId)?.rating ?? 'unrated') === filter)) ?? [];
  const index = Math.max(0, cards.findIndex(i => i.itemId === active));
  function select(n: number) {
    const i = cards[n];
    if (!i) return;
    setActive(i.itemId);
    root.current?.querySelectorAll('article')[n]?.scrollIntoView({ block: 'nearest' });
  }
  function rate(i: BatchItem, rating: typeof grades[number]) {
    if (saving || !byId.has(i.loraId)) return;
    setSaving(true);
    lab.save({ id: i.loraId, rating }).then(row => {
      update(row);
      if (filter === 'unrated') select(cards.indexOf(i) + 1);
    }).catch(fail).finally(() => setSaving(false));
  }
  const keyboard = useEffectEvent((e: KeyboardEvent) => {
    if (!cards.length || !root.current?.getClientRects().length || document.querySelector('dialog[open]') ||
      e.ctrlKey || e.altKey || e.metaKey || e.repeat || e.defaultPrevented ||
      e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable], video')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') select(index + (e.key === 'ArrowLeft' ? -1 : 1));
    else if (/^[1-4]$/.test(e.key)) rate(cards[index], grades[Number(e.key) - 1]);
    else return;
    e.preventDefault();
  });
  useEffect(() => {
    const handle = (e: KeyboardEvent) => keyboard(e);
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, []);
  return <section className="lab-panel" ref={root}>
    <div className="v2-actions">
      <h2>{t.batch.review} · {cards.length}</h2>
      {(['all', 'unrated', ...grades] as const).map(value => <Button key={value} size="sm"
        variant={filter === value ? 'primary' : 'ghost'} onClick={() => setFilter(value)}>
        {value === 'all' ? t.all : value === 'unrated' ? t.batch.unrated : t.lab[value]}</Button>)}
      <DeleteLoras items={items} refresh={refresh} />
    </div>
    <div className="eval-grid">{cards.map((i, n) => {
      const lora = byId.get(i.loraId);
      return <article key={i.itemId} className="lab-panel" data-active={n === index}
        onPointerDown={() => setActive(i.itemId)} onFocus={() => setActive(i.itemId)}>
        <strong>{lora?.displayName ?? i.loraFileName} {qualityLabel(lora?.quality)}</strong>
        <Preview item={i} />
        <small>{t.loraStrength} {i.loraStrength} · {t.seed} {batch?.seed}</small>
        {i.draftTraceId && <Button size="sm" variant="ghost" onClick={() => openTrace(i.draftTraceId!)}>{i.draftTraceId}</Button>}
        {lora ? <div className="v2-actions">{grades.map((grade, k) =>
          <Button key={grade} size="sm" data-grade={grade} disabled={saving} aria-pressed={lora.rating === grade}
            variant={lora.rating === grade ? 'primary' : 'secondary'} onClick={() => rate(i, grade)}>
            {k + 1} {t.lab[grade]}</Button>)}</div> : <small>{t.batch.unavailable}</small>}
      </article>;
    })}</div>
  </section>;
}
