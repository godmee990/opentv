import { Button } from 'open-design-ui/button';
import { useState } from 'react';
import type { PodIssue } from '@shared/lora';
import { checkRef2va, connectPod } from '../api/lora';
import { useLoraCopy } from './useLoraCopy';

export function LoraPod({ issue, refresh }: { issue?: PodIssue; refresh: () => Promise<void> }) {
  const t = useLoraCopy();
  const [login, edit] = useState('');
  const [ticket, confirm] = useState<string>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [message, show] = useState('');
  const [open, expand] = useState(false);
  async function submit() {
    lock(true);
    fail('');
    show('');
    confirm(undefined);
    try {
      const [result, status] = await Promise.all([connectPod(ticket ? { ticket } : { login: login.trim() }), checkRef2va()]);
      if ('error' in result) fail(t.pod[result.error]);
      else {
        confirm(result.ticket);
        show((result.ticket ? t.pod.checked : ticket ? t.pod.saved : t.pod.success) + ' ' + t.ref2va[status]);
        if (!result.ticket) edit('');
      }
    } catch {
      fail(t.error);
    } finally {
      await refresh();
      lock(false);
    }
  }
  const editing = issue === 'mismatch' || open;
  return <div className="lr-row lr-pod">
    {issue && <span>{t.pod[issue]}</span>}
    {editing && <input aria-label={t.pod.input} placeholder={t.pod.input} autoComplete="off" value={login} disabled={busy}
      onChange={e => { edit(e.target.value); confirm(undefined); show(''); fail(''); }} />}
    {!issue && !open && <Button variant="plain" onClick={() => expand(true)}>{t.pod.open}</Button>}
    <Button variant="plain" disabled={busy} onClick={submit}>{busy ? t.busy : ticket ? t.pod.apply : t.pod.check}</Button>
    {error ? <span role="alert">{error}</span> : <span role="status">{message}</span>}
  </div>;
}
