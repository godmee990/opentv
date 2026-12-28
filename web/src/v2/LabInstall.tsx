import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { Lora, Transfer } from '@shared/v2/lab';
import type { SshBinding } from '@shared/v2/types';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';

export function LabInstall({ item, update, fail }: {
  item: Lora; update: (item: Lora) => void; fail: (error: Error) => void;
}) {
  const t = useI18n().v2;
  const copy = t.lab;
  const [transfer, setTransfer] = useState<Transfer>();
  const [binding, setBinding] = useState<SshBinding>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { lab.binding().then(setBinding).catch(fail); }, [fail]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await lab.transfer(item.id);
        if (!active) return;
        setTransfer(next);
        if (next.status === 'downloading') timer = setTimeout(poll, 900);
        else if (next.status !== item.installStatus) update({ ...item, installStatus: next.status });
      } catch (error) {
        if (active && error instanceof Error) fail(error);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [item, transfer?.status, fail, update]);
  const status = transfer?.status ?? item.installStatus ?? 'not_installed';
  const pending = status === 'downloading';
  async function connect(save: boolean) {
    if (!binding) return;
    setBusy(true);
    setMessage('');
    try {
      if (save) await lab.bind(binding);
      else await lab.check(binding);
      setMessage(save ? t.saved : copy.checked);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t.fail);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <div className="v2-actions">
      <h2>{item.displayName}</h2>
      <strong className="lab-badge" role="status" data-status={status}>
        {status === 'failed' ? copy.installFailed : copy[status]} {pending && transfer?.totalBytes ? transfer.percent + '%' : ''}
      </strong>
      {status !== 'installed' && <Button disabled={pending || !item.downloadUrl} onClick={() =>
        lab.install(item.id).then(setTransfer).catch(fail)}>{status === 'failed' ? copy.retryInstall : copy.install}</Button>}
    </div>
    <small>{transfer?.fileName ?? item.fileName}
      {item.installedFileName && item.installedFileName !== transfer?.fileName && ' · ' + item.installedFileName}
      {!item.downloadUrl && status !== 'installed' && copy.noSource}</small>
    {transfer && pending && <div className="lab-progress">
      <progress value={transfer.totalBytes ? transfer.percent : undefined} max={100} />
      {transfer.bytesDownloaded.toLocaleString()} / {transfer.totalBytes.toLocaleString()} B
    </div>}
    {transfer?.error && <p role="alert">{transfer.error}</p>}
    <details>
      <summary>{copy.check} · {copy.bind}</summary>
      {binding && <div className="v2-fields v2-numbers">
        {(['podId', 'networkVolumeId', 'sshHost', 'sshPort', 'sshUser', 'sshKeyPath', 'remoteLorasDir'] as const).map(key =>
          <label key={key}>{key === 'podId' || key === 'networkVolumeId' ? t[key] : copy[key]}
            <input type={key === 'sshPort' ? 'number' : 'text'} value={binding[key]} readOnly={key === 'networkVolumeId'}
              onChange={event => {
                setMessage('');
                setBinding({ ...binding, [key]: key === 'sshPort' ? event.target.valueAsNumber : event.target.value });
              }} /></label>)}
        <Button disabled={busy} onClick={() => connect(false)}>{copy.check}</Button>
        <Button disabled={busy} onClick={() => connect(true)}>{copy.bind}</Button>
        <span role="status">{busy ? t.loading : message}</span>
      </div>}
    </details>
  </>;
}
