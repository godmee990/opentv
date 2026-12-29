import { DeleteLoras } from './DeleteLoras';
import { fitsRef2VA } from '@shared/v2/lora-quality';
import { BatchButton } from './BatchButton';
import { qualityLabel, useJob } from './LoraQuality';
import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { needsCard, ratings, type Lora, type Review, type Transfer } from '@shared/v2/lab';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';

export function ReviewFields({ item }: { item?: Review }) {
  const t = useI18n().v2.lab;
  return <>
    <label>{t.rating}<select name="rating" defaultValue={item?.rating ?? ''}>
      <option value="">—</option>
      {ratings.map(value => <option key={value} value={value}>{t[value]}</option>)}
    </select></label>
    <label>{t.notes}<textarea name="notes" defaultValue={item?.notes} /></label>
  </>;
}

export function readReview(form: FormData): Review {
  return { notes: String(form.get('notes')), rating: ratings.find(value => value === form.get('rating')) ?? null };
}

export function LabLibrary({ cleanup, model, selected, choose, update, revision, fail, transfers, synced }: {
  cleanup: () => Promise<void>; model: string; update: (item?: Lora) => void; revision: number;
  transfers: Record<string, Transfer>; synced: () => void;
  selected?: Lora; choose: (item: Lora) => void; fail: (error: Error) => void;
}) {
  const t = useI18n().v2;
  const copy = t.lab;
  const [items, setItems] = useState<Lora[]>([]);
  const [excluded, setExcluded] = useState<Awaited<ReturnType<typeof lab.excluded>>>();
  async function load() {
    const [rows, summary] = await Promise.all([lab.loras(), lab.excluded()]);
    setItems(rows);
    setExcluded(summary);
    return rows;
  }
  const [tier, setTier] = useState('');
  const [fit, setFit] = useState('');
  async function refresh() {
    const rows = await load();
    const current = rows.find(row => row.id === selected?.id);
    update(current);
  }
  const job = useJob(lab.quality, refresh, fail);
  const cards = useJob(lab.cardStatus, refresh, fail);
  const [query, setQuery] = useState('');
  const [rating, setRating] = useState('');
  const [status, setStatus] = useState('');
  const [count, setCount] = useState<number>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { load().catch(fail); }, [fail, revision]);
  useEffect(() => {
    if (selected) setItems(list => list.map(row => row.id === selected.id ? selected : row));
  }, [selected]);
  async function sync() {
    setBusy(true);
    try {
      await lab.sync();
      const rows = await load();
      setCount(rows.length);
      synced();
      const refreshed = rows.find(row => row.id === selected?.id);
      if (refreshed) choose(refreshed);
      else update(undefined);
    } finally {
      setBusy(false);
    }
  }
  function editor(item?: Lora) {
    return <details key={item?.updatedAt ?? 'add'}>
      <summary>{item ? copy.edit : copy.add}</summary>
      <form className="v2-fields" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const details = event.currentTarget.closest('details');
        const fileName = String(form.get('fileName'));
        lab.save({
          id: item?.id, fileName, displayName: String(form.get('displayName')).trim() || fileName,
          downloadUrl: String(form.get('downloadUrl')), usageGuide: String(form.get('usageGuide')),
          category: String(form.get('category')), triggerWords: String(form.get('triggerWords')),
          tags: String(form.get('tags')).split(',').map(tag => tag.trim()).filter(Boolean),
          defaultStrength: Number(form.get('defaultStrength')), ...readReview(form),
        }).then(saved => {
          if (details) details.open = false;
          if (saved.catalogRole !== 'lora') return refresh();
          setItems(list => [saved, ...list.filter(row => row.id !== saved.id)]);
          choose(saved);
        }).catch(fail);
      }}>
        {(['fileName', 'displayName', 'triggerWords', 'category', 'tags'] as const).map(key =>
          <label key={key}>{copy[key]}<input name={key} required={key === 'fileName'}
            defaultValue={key === 'tags' ? item?.tags.join(', ') : item?.[key]} /></label>)}
        <label>{copy.defaultStrength}<input type="number" min="-2" max="2" step="any" required
          name="defaultStrength" defaultValue={item?.defaultStrength ?? 1} /></label>
        <label>URL<input name="downloadUrl" type="url" defaultValue={item?.downloadUrl} /></label>
        <label>{copy.guide}<textarea name="usageGuide" defaultValue={item?.usageGuide} /></label>
        <ReviewFields item={item} />
        <Button type="submit">{copy.save}</Button>
      </form>
    </details>;
  }
  const matches = items.filter(item => (!rating || item.rating === rating) &&
    (!tier || tier.includes(item.quality?.qualityTier ?? '-')) && (!fit || fitsRef2VA(item.quality?.pipelineFit)) &&
    [item.fileName, item.originalFileName ?? '', ...item.legacyFileNames ?? [], item.displayName, item.category,
      item.notes, item.triggerWords, ...item.tags]
      .some(value => value.toLowerCase().includes(query.toLowerCase())));
  const statusOf = (item: Lora) => transfers[item.id]?.status ?? item.installStatus ?? 'not_installed';
  const counts = { installed: 0, not_installed: 0, downloading: 0, failed: 0 };
  for (const item of matches) counts[statusOf(item)]++;
  return <aside className="lab-panel lab-library">
    <h2>{copy.library} · {items.length}</h2>
    <DeleteLoras items={items} refresh={cleanup} />
    <Button data-lab="sync" disabled={busy} onClick={() => sync().catch(fail)}>{busy ? t.loading : copy.sync}</Button>
    <Button variant="secondary" disabled={job.running} onClick={() => job.start(lab.refresh)}>{copy.refresh}</Button>
    {job.progress}
    <BatchButton model={model} title={t.cards.batch} count={items.filter(item => needsCard(item)).length}
      kind="cards" disabled={busy || cards.running || job.running} run={() => cards.start(lab.extractCards)} />
    {cards.progress}
    {count !== undefined && <span role="status">{copy.synced} · {count}</span>}
    <div className="v2-fields lab-filters">
      <label>{copy.search}<input type="search" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <label>{copy.tier}<select name="tier" value={tier} onChange={e => setTier(e.target.value)}>
        <option value="">{t.all}</option><option value="SA">{copy.curated}</option><option value="S">{copy.onlyS}</option>
      </select></label>
      <label>{copy.fit}<select name="fit" value={fit} onChange={e => setFit(e.target.value)}>
        <option value="">{t.all}</option><option value="ref2va">{copy.compatible}</option>
      </select></label>
      <label>{copy.rating}<select value={rating} onChange={e => setRating(e.target.value)}>
        <option value="">{t.all}</option>
        {ratings.map(key => <option key={key} value={key}>{copy[key]}</option>)}
      </select></label>
      <label>{copy.installStatus}<select name="installStatus" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">{t.all} ({matches.length})</option>
        {Object.entries(copy.badges).map(([key, label]) =>
          <option key={key} value={key}>{label} ({counts[key as Transfer['status']]})</option>)}
      </select></label>
    </div>
    {excluded && excluded.counts.total > 0 && <details className="lab-excluded">
      <summary>{copy.excluded} · {copy.systemTurbo} {excluded.counts.systemTurbo} · {copy.incompatible} {excluded.counts.incompatible}</summary>
      {(['systemTurbo', 'incompatible'] as const).map(role => excluded[role].map(({ fileName }) =>
        <div key={fileName}><strong>{copy[role]}</strong> {fileName}</div>))}
    </details>}
    <div className="lab-list">
      {matches.filter(item => !status || statusOf(item) === status).map(item =>
        <Button key={item.id} variant={selected?.id === item.id ? 'primary' : 'ghost'}
          title={item.fileName} onClick={() => choose(item)}>
          <span><b>{qualityLabel(item.quality)}</b> {item.displayName}</span>
          <strong data-status={statusOf(item)}>{copy.badges[statusOf(item)]}</strong>
        </Button>)}
    </div>
    <form className="v2-fields" onSubmit={event => {
      event.preventDefault();
      lab.importUrl(String(new FormData(event.currentTarget).get('url'))).then(item => {
        if (item.catalogRole !== 'lora') return refresh();
        setItems(list => [item, ...list]);
        choose(item);
      }).catch(fail);
    }}>
      <label>{copy.importUrl}<input name="url" type="url" required /></label>
      <Button type="submit">{copy.importUrl}</Button>
    </form>
    {selected && editor(selected)}
    {editor()}
  </aside>;
}
