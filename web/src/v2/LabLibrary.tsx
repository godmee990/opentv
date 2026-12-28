import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { ratings, type Lora, type Review } from '@shared/v2/lab';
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

export function LabLibrary({ selected, choose, fail }: {
  selected?: Lora; choose: (item: Lora) => void; fail: (error: Error) => void;
}) {
  const t = useI18n().v2;
  const copy = t.lab;
  const [items, setItems] = useState<Lora[]>([]);
  const [query, setQuery] = useState('');
  const [rating, setRating] = useState('');
  const [count, setCount] = useState<number>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { lab.loras().then(setItems).catch(fail); }, [fail]);
  async function sync() {
    setBusy(true);
    try {
      setCount((await lab.sync()).count);
      setItems(await lab.loras());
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
          category: String(form.get('category')), triggerWords: String(form.get('triggerWords')),
          tags: String(form.get('tags')).split(',').map(tag => tag.trim()).filter(Boolean),
          defaultStrength: Number(form.get('defaultStrength')), ...readReview(form),
        }).then(saved => {
          if (details) details.open = false;
          setItems(list => [saved, ...list.filter(row => row.id !== saved.id)]);
          choose(saved);
        }).catch(fail);
      }}>
        {(['fileName', 'displayName', 'triggerWords', 'category', 'tags'] as const).map(key =>
          <label key={key}>{copy[key]}<input name={key} required={key === 'fileName'}
            defaultValue={key === 'tags' ? item?.tags.join(', ') : item?.[key]} /></label>)}
        <label>{copy.defaultStrength}<input type="number" min="-2" max="2" step="any" required
          name="defaultStrength" defaultValue={item?.defaultStrength ?? 1} /></label>
        <ReviewFields item={item} />
        <Button type="submit">{copy.save}</Button>
      </form>
    </details>;
  }
  const matches = items.filter(item => (!rating || item.rating === rating) &&
    [item.fileName, item.displayName, item.category, item.notes, item.triggerWords, ...item.tags]
      .some(value => value.toLowerCase().includes(query.toLowerCase())));
  return <aside className="lab-panel lab-library">
    <h2>{copy.library} · {items.length}</h2>
    <Button data-lab="sync" disabled={busy} onClick={() => sync().catch(fail)}>{busy ? t.loading : copy.sync}</Button>
    {count !== undefined && <span role="status">{copy.synced} · {count}</span>}
    <div className="v2-fields">
      <label>{copy.search}<input type="search" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <label>{copy.rating}<select value={rating} onChange={e => setRating(e.target.value)}>
        <option value="">{t.all}</option>
        {ratings.map(key => <option key={key} value={key}>{copy[key]}</option>)}
      </select></label>
    </div>
    <div className="lab-list">
      {matches.map(item => <Button key={item.id} variant={selected?.id === item.id ? 'primary' : 'ghost'}
        title={item.fileName} onClick={() => choose(item)}><span>{item.displayName}</span></Button>)}
    </div>
    {selected && editor(selected)}
    {editor()}
  </aside>;
}
