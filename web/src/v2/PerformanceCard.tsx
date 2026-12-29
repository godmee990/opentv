import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import { cardLists, type Lora, type PerformanceCard } from '@shared/v2/lab';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';
import { Waiting } from './DirectorChat';

type Props = {
  item: Lora; fail: (error: Error) => void; refresh: () => void;
  openTrace: (id: string) => void;
};

function Extract({ item, fail, refresh, quick }: Omit<Props, 'openTrace'> & { quick?: boolean }) {
  const t = useI18n().v2;
  const [busy, setBusy] = useState(false);
  const [replace, setReplace] = useState(false);
  const manual = !!item.performanceCard?.manualOverride;
  return <>
    {manual && <label><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} />
      {t.cards.replace}</label>}
    <Button disabled={busy || (manual && !replace)} onClick={() => {
      setBusy(true);
      lab.extractCard(item.id, manual && replace).then(result => {
        refresh();
        if (result.error) fail(new Error(result.error));
      }).catch(fail).finally(() => setBusy(false));
    }}>{quick ? t.cards.quick : t.cards.extract}</Button>
    {busy && <><span className="card-spinner" aria-hidden="true" /><Waiting /></>}
  </>;
}

function Cues({ card }: { card: PerformanceCard }) {
  const t = useI18n().v2.cards;
  return <>
    <p>{[card.summaryZh, card.summaryEn].filter(Boolean).join(' · ')}</p>
    {cardLists.map(key => card[key].length > 0 && <div key={key}><strong>{t[key]}</strong> {card[key].join(' · ')}</div>)}
    {card.recommendedStrength !== null && <div>{t.recommendedStrength} {card.recommendedStrength}</div>}
  </>;
}

export function DirectorCard({ enabled, toggle, ...props }: Props & { enabled: boolean; toggle: (on: boolean) => void }) {
  const t = useI18n().v2.cards;
  const card = props.item.performanceCard;
  if (card?.status !== 'ready') return <div className="v2-actions"><Extract {...props} quick /></div>;
  return <div className="v2-card">
    <label><input name="useLoraCard" type="checkbox" checked={enabled} onChange={e => toggle(e.target.checked)} /> {t.inject}</label>
    <details><summary>{t.title}</summary><Cues card={card} /></details>
  </div>;
}

export function CardEditor(props: Props) {
  const { item, refresh, fail, openTrace } = props;
  const t = useI18n().v2;
  const copy = t.cards;
  const card = item.performanceCard;
  const trace = card?.traceId;
  const [saving, setSaving] = useState(false);
  return <section className="v2-card">
    <div className="v2-actions">
      <h2>{copy.title}</h2>
      {card?.manualOverride && <small>{copy.manual}</small>}
      <Extract {...props} />
      {trace && <Button variant="ghost" data-card-trace="" onClick={() => openTrace(trace)}>{trace}</Button>}
    </div>
    {card?.error && <p role="alert">{card.error}</p>}
    {card?.status === 'ready' && <Cues card={card} />}
    <details key={card?.updatedAt}>
      <summary>{copy.edit}</summary>
      <form className="v2-fields" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const lists = Object.fromEntries(cardLists.map(key =>
          [key, String(data.get(key)).split('\n').map(line => line.trim()).filter(Boolean)]));
        const strength = data.get('recommendedStrength');
        setSaving(true);
        lab.saveCard(item.id, { ...lists, summaryZh: String(data.get('summaryZh')), summaryEn: String(data.get('summaryEn')),
          recommendedStrength: strength ? Number(strength) : null }).then(refresh).catch(fail).finally(() => setSaving(false));
      }}>
        {(['summaryZh', 'summaryEn', ...cardLists] as const).map(key => <label key={key}>{copy[key]}
          <textarea name={key} rows={2} defaultValue={key === 'summaryEn' || key === 'summaryZh'
            ? card?.[key] : card?.[key].join('\n')} /></label>)}
        <label>{copy.recommendedStrength}<input name="recommendedStrength" type="number" min="-2" max="2" step="any"
          defaultValue={card?.recommendedStrength ?? ''} /></label>
        <Button type="submit" disabled={saving}>{t.lab.save}</Button>
      </form>
    </details>
  </section>;
}
