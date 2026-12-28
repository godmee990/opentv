import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { CallSummary, LlmCallRecord } from '@shared/v2/types';
import { v2 } from '../api/v2';
import { useI18n } from '../store/useI18n';

export function AuditLog({ initialTrace, slot = '' }: { initialTrace: string; slot?: string }) {
  const t = useI18n().v2;
  const [query, setQuery] = useState(() => new URLSearchParams(slot ? { promptSlotId: slot } : {}));
  const [page, setPage] = useState<{ items: CallSummary[]; hasMore: boolean }>();
  const [trace, setTrace] = useState(initialTrace);
  const [detail, setDetail] = useState<LlmCallRecord>();
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const offset = Number(query.get('offset') || 0);
  function move(next: number) {
    const params = new URLSearchParams(query);
    params.set('offset', String(next));
    setQuery(params);
  }
  useEffect(() => {
    let active = true;
    setError('');
    setPage(undefined);
    v2.logs(query).then(data => {
      if (active) setPage(data);
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [query]);
  useEffect(() => {
    if (!trace) return;
    let active = true;
    v2.detail(trace).then(data => {
      if (!active) return;
      setDetail(data);
      dialog.current?.showModal();
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [trace]);
  return <>
    <form className="v2-fields" onSubmit={e => {
      e.preventDefault();
      const params = new URLSearchParams();
      new FormData(e.currentTarget).forEach((value, name) => params.set(name, String(value).trim()));
      setQuery(params);
    }}>
      {(['entryPoint', 'promptSlotId', 'model', 'q'] as const).map(name =>
        <label key={name}>{t[name]}<input name={name} defaultValue={name === 'promptSlotId' ? slot : ''} /></label>)}
      <label>{t.status}<select name="status"><option value="">{t.all}</option>
        {['ok', 'error', 'refused'].map(status => <option key={status}>{status}</option>)}
      </select></label>
      <Button type="submit">{t.filter}</Button>
    </form>
    {error && <p role="alert">{error}</p>}
    {!page && !error && <p>{t.loading}</p>}
    {page && !page.items.length && <p>{t.empty}</p>}
    {page && page.items.length > 0 && <div className="v2-table"><table>
      <thead><tr>{[t.timestamp, t.entryPoint, t.promptSlotId, t.model, t.status, 'HTTP', t.latency].map(title =>
        <th key={title}>{title}</th>)}</tr></thead>
      <tbody>{page.items.map(row => <tr key={row.traceId} onClick={() => setTrace(row.traceId)}>
        <td><Button variant="ghost" size="sm" onClick={() => setTrace(row.traceId)}>
          {new Date(row.timestamp).toLocaleString()}</Button></td>
        <td>{row.entryPoint}</td><td>{row.promptSlotId ?? '—'}</td><td>{row.model}</td>
        <td className={row.status === 'ok' ? 'v2-pass' : 'v2-fail'}>{row.status}</td>
        <td>{row.httpStatus ?? '—'}</td><td>{row.latencyMs} ms</td>
      </tr>)}</tbody>
    </table></div>}
    <div className="v2-actions">
      <Button variant="secondary" disabled={!offset} onClick={() => move(offset - 30)}>{t.previous}</Button>
      <Button variant="secondary" disabled={!page?.hasMore} onClick={() => move(offset + 30)}>{t.next}</Button>
    </div>
    <dialog className="v2-detail" ref={dialog} onClose={() => setTrace('')}>
      <Button variant="secondary" onClick={() => dialog.current?.close()}>{t.close}</Button>
      {detail && <>
        <h2>{detail.entryPoint} · {detail.status}</h2>
        <p>traceId · {detail.traceId}</p>
        <p>{detail.model} · HTTP {detail.httpStatus ?? '—'} · {detail.latencyMs} ms</p>
        {(['params', 'messages', 'rawResponse', 'upstreamError'] as const).map(name =>
          <section key={name}><h3>{t[name]}</h3><pre>{JSON.stringify(detail[name], null, 2)}</pre></section>)}
      </>}
    </dialog>
  </>;
}
