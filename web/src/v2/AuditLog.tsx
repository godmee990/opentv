import { LazyStyle } from '../components/common/LazyStyle';
import auditCss from './audit-drawer.css?inline';
import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { CallSummary, LlmCallRecord } from '@shared/v2/types';
import { v2 } from '../api/v2';
import { useI18n } from '../store/useI18n';

export function AuditLog({ openTrace, slot }: { openTrace: (id: string) => void; slot: string }) {
  const t = useI18n().v2;
  const [query, setQuery] = useState(() => new URLSearchParams(slot ? { promptSlotId: slot } : {}));
  const [page, setPage] = useState<{ items: CallSummary[]; hasMore: boolean }>();
  const [error, setError] = useState('');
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
      <tbody>{page.items.map(row => <tr key={row.traceId} onClick={() => openTrace(row.traceId)}>
        <td><Button variant="ghost" size="sm">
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
  </>;
}

export function AuditDrawer({ trace, onClose }: { trace: string; onClose: () => void }) {
  const t = useI18n().v2;
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<LlmCallRecord>();
  const [error, setError] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    v2.detail(trace).then(data => {
      if (active) setDetail(data);
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [trace]);
  return <dialog className="v2-detail" ref={dialog} aria-label={t.logs} onClose={onClose}
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
    onClick={event => {
      if (event.target === event.currentTarget) event.currentTarget.close();
    }}>
    <LazyStyle id="audit-drawer" css={auditCss} />
    <header>
      <Button variant="secondary" onClick={() => dialog.current?.close()}>{t.close}</Button>
      <h2>{detail ? detail.entryPoint + ' · ' + detail.status : t.logs}</h2>
    </header>
    <div className="v2-detail-body">
      {error && <p role="alert">{error}</p>}
      {!detail && !error && <p role="status">{t.loading}</p>}
      {detail && <>
        <p>traceId · {detail.traceId}</p>
        <p>{detail.model} · HTTP {detail.httpStatus ?? '—'} · {detail.latencyMs} ms</p>
        {(['params', 'messages', 'rawResponse', 'upstreamError'] as const).filter(name =>
          name !== 'upstreamError' || detail.upstreamError != null).map(name =>
          <section key={name}><h3>{t[name]}</h3><pre>{JSON.stringify(detail[name], null, 2)}</pre></section>)}
      </>}
    </div>
  </dialog>;
}
