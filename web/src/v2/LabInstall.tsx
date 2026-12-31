import { use, useEffect, useEffectEvent, useState } from 'react';
import { StudioRoleContext } from './StudioRole';
import { Button } from 'open-design-ui/button';
import type { Lora, Transfer } from '@shared/v2/lab';
import type { SshBinding } from '@shared/v2/types';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';

export function useTransfers(item: Lora | undefined, fail: (error: Error) => void, refresh?: () => void) {
  const [transfers, setTransfers] = useState<Record<string, Transfer>>({});
  useEffect(() => {
    if (!item) return;
    let active = true;
    lab.transfer(item.id).then(next => {
      if (active) setTransfers(prev => prev[item.id]?.status === 'downloading' ? prev : { ...prev, [item.id]: next });
    }).catch(fail);
    return () => { active = false; };
  }, [item, fail]);
  const downloading = Object.values(transfers).some(value => value.status === 'downloading');
  const poll = useEffectEvent(() => {
    for (const [id, current] of Object.entries(transfers)) {
      if (current.status !== 'downloading') continue;
      lab.transfer(id).then(next => {
        if (next.status === 'installed') refresh?.();
        setTransfers(prev => prev[id] === current ? { ...prev, [id]: next } : prev);
      }).catch(fail);
    }
  });
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(poll, 900);
    return () => clearInterval(timer);
  }, [downloading]);
  async function install(id: string) {
    const next = await lab.install(id);
    setTransfers(prev => ({ ...prev, [id]: next }));
  }
  function synced() {
    setTransfers(prev => Object.fromEntries(Object.entries(prev).filter(([, value]) => value.status === 'downloading')));
  }
  return { transfers, install, synced };
}

export function DownloadProgress({ transfer }: { transfer?: Transfer }) {
  const copy = useI18n().v2.lab;
  if (transfer?.status !== 'downloading') return null;
  const { percent, bytesDownloaded, totalBytes, verifying } = transfer;
  const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1) + ' MB';
  return <div className="lab-progress" role="status">
    <progress aria-label={copy.downloading} value={totalBytes ? percent : undefined} max={100} />
    <span>{verifying ? copy.verifying : bytesDownloaded ? copy.downloading : copy.connecting}
      {totalBytes ? ' · ' + percent + '% · ' + mb(bytesDownloaded) + ' / ' + mb(totalBytes) : ' · ' + mb(bytesDownloaded)}</span>
  </div>;
}

export function LabInstall({ item, transfer, install, fail }: {
  item: Lora; transfer?: Transfer; install: (id: string) => Promise<void>; fail: (error: Error) => void;
}) {
  const t = useI18n().v2;
  const copy = t.lab;
  const [binding, setBinding] = useState<SshBinding>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const member = use(StudioRoleContext) === 'member';
  useEffect(() => { if (!member) lab.binding().then(setBinding).catch(fail); }, [fail, member]);
  if (member) return null;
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
        install(item.id).catch(fail)}>{status === 'failed' ? copy.retryInstall : copy.install}</Button>}
    </div>
    <small>{transfer?.fileName ?? item.fileName}
      {item.installedFileName && item.installedFileName !== transfer?.fileName && ' · ' + item.installedFileName}
      {!item.downloadUrl && status !== 'installed' && copy.noSource}</small>
    <DownloadProgress transfer={transfer} />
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
