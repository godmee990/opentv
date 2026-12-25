import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import Delete from 'open-design-ui/icons/delete-bin-line';
import Close from 'open-design-ui/icons/close-line';
import type { LabSession, LabTurn } from '@shared/model-lab';
import { useI18n } from '../store/useI18n';
import { modelLab } from '../api/client';

export function ModelLabHistory({ id, revision, busy, close, select, removed }: {
  id: string; revision: number; busy: boolean; close: () => void;
  select: (key: string, turns: LabTurn[]) => void; removed: () => void;
}) {
  const t = useI18n().modelLab;
  const [query, setQuery] = useState('');
  const [sessions, setSessions] = useState<LabSession[]>();
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      modelLab.search(query, controller.signal).then(list => {
        if (!controller.signal.aborted) { setSessions(list); setError(false); }
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    }, query ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [id, revision, query, refresh]);

  async function action(key: string, remove: boolean) {
    setPending(true);
    setConfirm('');
    try {
      if (remove) {
        await modelLab.remove(key);
        if (key === id) removed();
        setRefresh(n => n + 1);
      } else {
        const turns = await modelLab.turns(key);
        if (!turns.length) throw Error('Missing chat');
        select(key, turns);
      }
      setError(false);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return <aside className="lab-history" aria-label={t.history}>
    <div className="lab-row"><h2>{t.history}</h2>
      <Button variant="plain" aria-label={t.close} onClick={close}><Close /></Button>
    </div>
    <input aria-label={t.searchHistory} placeholder={t.searchHistory} maxLength={512} value={query}
      onChange={e => { setQuery(e.target.value); setConfirm(''); }} />
    {error && <div role="alert">{t.historyError}
      <Button variant="plain" onClick={() => setRefresh(n => n + 1)}>{t.retry}</Button>
    </div>}
    <div className="lab-sessions">
      {!error && sessions?.length === 0 && <p>{query ? t.noResults : t.noHistory}</p>}
      {sessions?.map(s => <div key={s.id} className="lab-session" aria-current={s.id === id}>
        <Button variant="plain" className="lab-open" disabled={busy || pending} onClick={() => void action(s.id, false)}>
          <strong>{s.title}</strong>
          <small>{new Date(s.updated).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {s.count} {t.turns}
            {s.unfinished > 0 && ' · ' + t.unfinished}</small>
        </Button>
        <Button variant="plain" aria-label={t.deleteChat} disabled={busy || pending} onClick={() => setConfirm(s.id)}><Delete /></Button>
        {confirm === s.id && <div className="lab-row">
          <Button variant="plain" onClick={() => setConfirm('')}>{t.cancel}</Button>
          <Button variant="plain" disabled={busy || pending} onClick={() => void action(s.id, true)}>{t.confirm}</Button>
        </div>}
      </div>)}
    </div>
    <small>{t.local}</small>
  </aside>;
}
