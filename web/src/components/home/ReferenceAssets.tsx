import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { roles, type ReferenceAsset } from '@shared/v2/lab';
import { lab } from '../../api/lab';
import { useI18n } from '../../store/useI18n';

export function ReferenceAssets({ query }: { query: string }) {
  const { assets: copy, v2 } = useI18n();
  const [items, setItems] = useState<ReferenceAsset[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [role, setRole] = useState<ReferenceAsset['slotRole']>('character');
  const names = { ...v2.lab, male: copy.male, female: copy.female, other: copy.other };
  useEffect(() => {
    let active = true;
    lab.assets().then(rows => {
      if (active) setItems(rows.filter(row => row.mediaKind === 'image'));
    }).catch(err => setError(err.message)).finally(() => setBusy(false));
    return () => { active = false; };
  }, []);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : v2.fail);
    } finally {
      setBusy(false);
    }
  }
  const visible = items.filter(item => [item.label, item.fileName, names[item.slotRole], item.notes]
    .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  const options = roles.map(key => <option key={key} value={key}>{names[key]}</option>);
  return <>
    <fieldset disabled={busy} className="otv-references">
      <div className="v2-actions">
        <h2>{copy.references} · {items.length}</h2>
        <select aria-label={copy.role} value={role} onChange={e => setRole(roles[e.target.selectedIndex])}>{options}</select>
        <label>{v2.lab.upload} <input type="file" accept=".png,.jpg,.jpeg,.webp" onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void run(async () => {
            const asset = await lab.upload(role, file, false);
            setItems(rows => [asset, ...rows]);
          });
        }} /></label>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="otv-reference-grid">
        {visible.map(item => <form className="otv-card otv-card-pad" key={item.id} onSubmit={e => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const slotRole = roles.find(key => key === data.get('role'));
          if (slotRole) void run(async () => {
            const updated = await lab.updateAsset(item.id, {
              slotRole, label: String(data.get('label')), notes: String(data.get('notes')), enabledByDefault: data.has('enabled'),
            });
            setItems(rows => rows.map(row => row.id === item.id ? updated : row));
          });
        }}>
          <img loading="lazy" src={lab.file(item.id)} alt={item.label} />
          <span title={item.fileName}>{item.fileName}</span>
          <select aria-label={copy.role} name="role" defaultValue={item.slotRole}>{options}</select>
          <input aria-label={copy.label} required name="label" defaultValue={item.label} placeholder={copy.label} />
          <input aria-label={v2.lab.notes} name="notes" maxLength={2000} defaultValue={item.notes} placeholder={v2.lab.notes} />
          <label><input type="checkbox" name="enabled" defaultChecked={item.enabledByDefault} /> {copy.enabled}</label>
          <div className="v2-actions">
            <Button size="sm" type="submit">{v2.save}</Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => {
              if (window.confirm(v2.lab.confirm)) void run(async () => {
                await lab.remove(item.id);
                setItems(rows => rows.filter(row => row.id !== item.id));
              });
            }}>{v2.lab.remove}</Button>
          </div>
        </form>)}
      </div>
    </fieldset>
    <h2>{copy.projects}</h2>
  </>;
}
