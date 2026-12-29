import { useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { Lora } from '@shared/v2/lab';
import { protectedWeight } from '@shared/v2/lora-delete';
import { batches } from '../api/batch';
import { useI18n } from '../store/useI18n';

export function DeleteLoras({ items, single, refresh }: { items: Lora[]; single?: boolean; refresh: () => Promise<void> }) {
  const t = useI18n().v2;
  const copy = t.batch;
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<Lora[]>([]);
  const [remote, setRemote] = useState(true);
  const [local, setLocal] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const candidates = items.filter(i => (single || i.rating === 'rejected') && !protectedWeight(i));
  const title = single ? copy.remove : copy.purge + ' (' + candidates.length + ')';
  async function remove() {
    setBusy(true);
    setError('');
    try {
      if (single) await batches.remove(snapshot[0].id);
      else {
        const result = await batches.purge(snapshot.map(i => i.id), { deleteLocal: local, deleteRemote: remote });
        setError(result.failed.map(f => f.fileName + ' · ' + f.error).join('\n'));
      }
      dialog.current?.close();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : t.fail);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <Button variant="secondary" data-cleanup={single ? 'single' : 'purge'} disabled={!candidates.length || busy} onClick={() => {
      setError('');
      setRemote(true);
      setLocal(true);
      setSnapshot(candidates);
      dialog.current?.showModal();
    }}>{title}</Button>
    {error && <p role="alert">{error}</p>}
    <dialog className="v2-batch cleanup" ref={dialog} aria-label={title}>
      <h2>{title}</h2>
      <p>{copy.warning}</p>
      <ul>{snapshot.map(i => <li key={i.id}>{i.fileName} · {i.installStatus === 'installed' ? t.lab.installed : t.lab.not_installed}</li>)}</ul>
      {single ? <p>{snapshot[0]?.installStatus === 'installed' && copy.remote} {copy.local}</p> : <>
        <p><label><input type="checkbox" checked={remote} onChange={e => setRemote(e.target.checked)} />{copy.remote}</label></p>
        <p><label><input type="checkbox" checked={local} onChange={e => setLocal(e.target.checked)} />{copy.local}</label></p>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="v2-actions">
        <Button variant="secondary" disabled={busy} onClick={() => dialog.current?.close()}>{t.cards.cancel}</Button>
        <Button data-delete-confirm="" disabled={busy || (!remote && !local)} onClick={() => void remove()}>{t.cards.confirm}</Button>
      </div>
    </dialog>
  </>;
}
