import { Button } from 'open-design-ui/button';
import { useEffect, useState } from 'react';
import type { Grade, LoraCatalog, LoraEntry, LoraNotes } from '@shared/lora';
import { api } from '../api/client';
import { loraLibrary, matchesLora } from '../api/lora';
import { LoraDraftPanel } from './LoraDraftPanel';
import { useI18n } from '../store/useI18n';
import './lora.css';

const grades: Grade[] = ['fair', 'good', 'excellent'];
const title = (f: LoraEntry) => f.personal?.name || f.title || f.path.split('/').at(-1);
const tags = (f: LoraEntry) => [...f.tags, ...(f.personal?.tags ?? '').split(/[,\uFF0C\u3001]/).map(tag => tag.trim())].filter(Boolean);
type Action = (...args: Parameters<typeof loraLibrary>) => Promise<boolean>;

export default function LoraPage() {
  const t = useI18n().lora;
  const [library, setLibrary] = useState<LoraCatalog>({ files: [], combos: [] });
  const [selected, select] = useState('');
  const [query, search] = useState('');
  const [filter, setFilter] = useState('');
  const [category, setCategory] = useState('');
  const [grade, setGrade] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const act: Action = async (action, body) => {
    setBusy(true);
    setStatus('');
    try {
      setLibrary(await loraLibrary(action, body));
      return true;
    } catch {
      setStatus(t.error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    let current = true;
    loraLibrary().then(value => { if (current) setLibrary(value); }, () => { if (current) setStatus(t.error); });
    return () => { current = false; };
  }, [t.error]);
  const files = library.files.filter(f => matchesLora(f, query) && (!category || tags(f).includes(category)) &&
    (!grade || grade === f.personal?.grade) && (!filter || (filter === 'favorite' ? f.personal?.favorite :
      filter === 'installed' ? f.installed : f.results.some(r => r.render.comparison?.arm !== 'A'))));
  const file = files.find(f => f.id === selected) ?? files[0];
  return <section className="lora lora-page" data-testid="loras">
    <header className="lr-row"><div><h1>{t.title}</h1><small>Sentinel7/h3 · {t.subtitle}</small></div>
      <span role="status">{busy ? t.busy : status}</span>
      <small>{library.synced && new Date(library.synced).toLocaleString()}</small>
      <Button variant="plain" className="primary" disabled={busy} onClick={() => act('sync')}>{t.sync}</Button>
    </header>
    <div className="lr-row">
      <input type="search" placeholder={t.search} value={query} onChange={e => search(e.target.value)} />
      <select aria-label={t.category} value={category} onChange={e => setCategory(e.target.value)}>
        <option value="">{t.category}</option>
        {[...new Set(library.files.flatMap(tags))].sort().map(tag => <option key={tag}>{tag}</option>)}
      </select>
      <select aria-label={t.grade} value={grade} onChange={e => setGrade(e.target.value)}>
        <option value="">{t.grade}</option>
        {grades.map(g => <option key={g} value={g}>{t[g]}</option>)}
      </select>
      {(['all', 'installed', 'favorite', 'tested'] as const).map(key => <Button variant="plain" key={key} aria-pressed={(filter || 'all') === key}
        onClick={() => setFilter(key === 'all' ? '' : key)}>{t[key]}</Button>)}
      <small>{files.length} / {library.files.length}</small>
    </div>
    <details><summary>{t.add}</summary>
      {!library.podReady ? <p>{t.config}</p> : <form className="lr-row" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        void act('install', { name: data.get('name'), size: Number(data.get('size')), sha256: data.get('sha256'), approveH3: true });
      }}>
        <input name="name" placeholder={t.filename} required />
        <input name="size" type="number" placeholder={t.size} min="1" required />
        <input name="sha256" placeholder="SHA256" pattern="[a-f0-9]{64}" required />
        <label><input type="checkbox" required /> {t.confirm}</label>
        <Button variant="plain" type="submit" disabled={busy}>{t.add}</Button>
      </form>}
    </details>
    {file ? <div className="lr-columns">
      <aside>{files.map(f => <Button variant="plain" key={f.id} aria-pressed={file.id === f.id} onClick={() => { select(f.id); setStatus(''); }}>
        <strong>{f.personal?.favorite && '★ '}{title(f)}</strong>
        <small>{f.installed && t.installed + ' · '}{f.personal?.grade && t[f.personal.grade] + ' · '}{f.path}</small>
      </Button>)}</aside>
      <article>
        <select aria-label={t.variants} value={file.id} onChange={e => { search(''); setFilter(''); setGrade(''); setCategory(''); select(e.target.value); }}>
          {library.files.filter(f => f.model === file.model).map(f =>
            <option key={f.id} value={f.id}>{f.path} · {f.sha256.slice(0, 10)}</option>)}
        </select>
        <Details key={[file.id, file.revision, file.available].join(':')} file={file} act={act} busy={busy} ready={!!library.podReady} />
      </article>
    </div> : <p>{t.empty}</p>}
  </section>;
}

function Details({ file, act, busy, ready }: {
  file: LoraEntry; act: Action; busy: boolean; ready: boolean;
}) {
  const t = useI18n().lora;
  const [edits, change] = useState<LoraNotes>();
  const [generating, lock] = useState(false);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState<string>();
  const original = file.personal ?? { name: '', description: '', notes: '', tags: '', favorite: false, example: '' };
  const personal = edits ?? original;
  const [gallery, load] = useState(false);
  const [blur, obscure] = useState(true);
  const example = personal.example || [...file.triggers, file.title].filter(Boolean).join(', ');
  const cover = file.results.find(r => r.take === personal.cover) ?? file.results.find(r => r.render.comparison?.arm !== 'A');
  const patch = (values: Partial<LoraNotes>) => change(previous => ({ ...previous ?? original, ...values }));
  async function save() {
    if (await act('notes', { id: file.id, personal })) {
      change(current => current === edits ? undefined : current);
      setSaved(true);
    }
  }
  return <>
    <div className="lr-row"><h2>{file.title || file.path}</h2>
      <span role="status">{edits ? t.unsaved : saved ? t.saved : ''}</span>
      <Button variant="plain" aria-pressed={personal.favorite} onClick={() => patch({ favorite: !personal.favorite })}>★ {t.favorite}</Button>
    </div>
    <LoraDraftPanel file={file} lock={lock} patch={patch} busy={busy} />
    <small>{file.revision === 'local' ? 'RunPod' : 'Sentinel7/h3'} · {t.license} {file.license || t.unknown} · {(file.size / 1048576).toFixed(1)} MiB</small>
    <details><summary>{t.source}</summary><code>{file.revision} / {file.path}<br />SHA256 {file.sha256}</code></details>
    <div className="lr-row">{file.tags.map(tag => <small key={tag}>{tag}</small>)}</div>
    <p>{t.triggers} · <code>{file.triggers.join(', ') || t.unknown}</code></p>
    {!file.available ? t.unavailable : !file.compatible ? t.incompatible : !ready ? t.config :
      <Button variant="plain" disabled={busy} onClick={() => act('install', { id: file.id, revision: file.revision })}>{file.installed ? t.verify : t.download}</Button>}
    {cover && <video key={cover.take} controls preload="metadata" src={api.getAssetFileUrl(cover.project, cover.asset)} />}
    <form onSubmit={e => { e.preventDefault(); if (!busy && !generating) void save(); }}>
      <div className="lr-row">{t.grade}
        {grades.map(g => <Button variant="plain" type="button" key={g} aria-pressed={personal.grade === g} onClick={() => patch({ grade: g })}>{t[g]}</Button>)}
        <Button variant="plain" type="button" onClick={() => patch({ grade: undefined })}>{t.clear}</Button>
      </div>
      <label>{t.notes}<textarea name="notes" value={personal.notes} onChange={e => patch({ notes: e.target.value })} /></label>
      {(['name', 'description', 'tags', 'example'] as const).map(key => <label key={key}>{t[key]}
        <textarea readOnly={generating} name={key} rows={key === 'description' ? 3 : 1} value={personal[key]} placeholder={key === 'example' ? example : ''}
          onChange={e => patch({ [key]: e.target.value })} />
      </label>)}
      <Button variant="plain" type="button" disabled={!example.trim()} onClick={async () => {
        try {
          await navigator.clipboard.writeText(example);
          setCopied(example);
        } catch {
          setCopied('');
        }
      }}>{copied === '' ? t.error : copied === example ? t.copied : t.copy}</Button>
      <div className="lr-row"><label>{t.strength} <input type="number" min="-2" max="2" step="any" value={personal.strength ?? ''}
        onChange={e => patch({ strength: e.target.value ? e.target.valueAsNumber : undefined })} /></label>
        <Button variant="plain" type="submit" className="primary" disabled={busy || generating}>{t.save}</Button></div>
    </form>
    {file.gallery.length > 0 && <Button variant="plain" onClick={() => load(!gallery)}>{gallery ? t.close : t.gallery}</Button>}
    {gallery && <div><Button variant="plain" onClick={() => obscure(!blur)}>{blur ? t.reveal : t.blur}</Button>
      <div className={blur ? 'lr-blur' : ''}>{file.gallery.map(({ type, url }, i) => type === 'video'
        ? <video controls={!blur} key={i} src={url} preload="metadata" /> : <img key={i} src={url} alt="" referrerPolicy="no-referrer" />)}</div></div>}
    <details><summary>{t.original}</summary><pre>{file.original || t.unknown}</pre></details>
    <h2>{t.history} · {file.results.length}</h2>
    {file.results.map(r => <div className="lr-row" key={r.take}>
      <video src={api.getAssetFileUrl(r.project, r.asset)} controls preload="none" />
      <small>{r.render.comparison?.arm} · {r.render.seed} · {(r.elapsed / 1000).toFixed(1)}s {r.chosen && t.chosen}</small>
      <Button variant="plain" onClick={() => patch({ cover: r.take })}>{t.cover}</Button>
    </div>)}
  </>;
}
