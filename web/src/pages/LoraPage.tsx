import { Button } from 'open-design-ui/button';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Grade, LoraCatalog, LoraEntry, LoraNotes } from '@shared/lora';
import { api } from '../api/client';
import { loraLibrary, loraProgress, matchesLora } from '../api/lora';
import { exampleFor, LoraExample } from './LoraExample';
import { LoraPod } from './LoraPod';
import { LoraQuickTest } from './LoraQuickTest';
import { LoraDraftPanel } from './LoraDraftPanel';
import { useLoraCopy } from './useLoraCopy';
import './lora.css';

const grades: Grade[] = ['fair', 'good', 'excellent'];
const title = (f: LoraEntry) => f.personal?.name || f.title || f.path.split('/').at(-1);
const tags = (f: LoraEntry) => [...f.tags, ...(f.personal?.tags ?? '').split(/[,\uFF0C\u3001]/).map(tag => tag.trim())].filter(Boolean);
type Action = (...args: Parameters<typeof loraLibrary>) => Promise<boolean>;

const installing = (file: LoraEntry) => !!file.progress && file.progress.phase !== 'failed';

function InstallStatus({ file, detail }: { file: LoraEntry; detail?: boolean }) {
  const t = useLoraCopy();
  const state = file.progress;
  if (!state) return file.installed ? <strong className="lr-installed">{t.installed}</strong> : detail ? <small>{t.absent}</small> : null;
  if (state.phase === 'failed') return <span className="lr-failure" role={detail ? 'alert' : undefined}>{t.failed} · {t.stages[state.at]} · {t.failures[state.at]}</span>;
  const bytes = state.phase === 'downloading' ? state.bytes : undefined;
  return <span role={detail ? 'status' : undefined}>
    {t[state.phase]} {bytes !== undefined && Math.floor(bytes / file.size * 100) + '%'}
    {detail && <>
      {bytes !== undefined && <small>{bytes.toLocaleString()} / {file.size.toLocaleString()} B</small>}
      <progress aria-label={t[state.phase]} value={bytes} max={file.size} />
    </>}
  </span>;
}

export default function LoraPage() {
  const t = useLoraCopy();
  const [library, setLibrary] = useState<LoraCatalog>({ files: [], combos: [] });
  const [selected, select] = useState('');
  const [query, search] = useState('');
  const [filter, setFilter] = useState('');
  const [category, setCategory] = useState('');
  const [grade, setGrade] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const transfers = useRef(new Set<string>());
  const [stale, setStale] = useState(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const next = await loraLibrary();
      if (request === revision.current) {
        setLibrary(next);
        setStale(false);
      }
    } catch {
      if (request === revision.current) {
        setStatus(t.error);
        setStale(true);
      }
    }
  }, [t.error]);
  async function install(file: LoraEntry) {
    if (installing(file) || transfers.current.has(file.id)) return;
    transfers.current.add(file.id);
    revision.current++;
    setStatus('');
    setLibrary(current => ({ ...current, files: current.files.map(f =>
      f === file ? { ...f, installed: undefined, progress: { phase: 'connecting' } } : f) }));
    try {
      await loraLibrary('install', { id: file.id, revision: file.revision, verifyOnly: !!file.installed });
    } catch {
      setStatus(t.error);
    }
    transfers.current.delete(file.id);
    await refresh();
  }
  const act: Action = async (action, body) => {
    setBusy(true);
    setStatus('');
    try {
      const next = await loraLibrary(action, body);
      revision.current++;
      if (action === 'remove-result' && filter === 'tested' &&
          !next.files.find(f => f.id === file.id)?.results.some(r => r.render.comparison?.arm !== 'A')) {
        select(file.id);
        setFilter('');
      }
      setLibrary(next);
      setStale(false);
      return true;
    } catch {
      if (action === 'remove-result') {
        setStatus(t.removeFailed);
        await refresh();
      } else setStatus(t.error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (stale || !library.files.some(installing)) return;
    const controller = new AbortController();
    const request = revision.current;
    const timer = setTimeout(async () => {
      try {
        const jobs = await loraProgress(controller.signal);
        if (controller.signal.aborted || request !== revision.current) return;
        const current = new Map(jobs.map(job => [job.id + job.revision + job.sha256, job.progress]));
        const statusFor = (file: LoraEntry) => current.get(file.id + file.revision + file.sha256);
        if (library.files.some(file => installing(file) && !statusFor(file))) {
          await refresh();
          return;
        }
        setLibrary({ ...library, files: library.files.map(file => {
          const progress = statusFor(file);
          return progress ? { ...file, installed: undefined, progress } : file;
        }) });
      } catch {
        if (!controller.signal.aborted) await refresh();
      }
    }, 750);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [library, refresh, stale]);
  const files = library.files.filter(f => matchesLora(f, query) && (!category || tags(f).includes(category)) &&
    (!grade || grade === f.personal?.grade) && (!filter || (filter === 'favorite' ? f.personal?.favorite :
      filter === 'installed' ? f.installed : f.results.some(r => r.render.comparison?.arm !== 'A'))));
  const file = files.find(f => f.id === selected) ?? files[0];
  return <section className="lora lora-page" data-testid="loras">
    <header className="lr-row"><div><h1>{t.title}</h1><small>Sentinel7/h3 · {t.subtitle}</small></div>
      <span role="status">{busy ? t.busy : status}</span>
      {stale && <Button variant="plain" data-testid="lora-refresh" onClick={() => { setStatus(''); void refresh(); }}>{t.pod.reload}</Button>}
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
    {!file && library.podIssue && <LoraPod issue={library.podIssue} refresh={refresh} />}
    {file ? <div className="lr-columns">
      <aside>{files.map(f => <Button variant="plain" key={f.id} aria-pressed={file.id === f.id} onClick={() => { select(f.id); setStatus(''); }}>
        <strong>{f.personal?.favorite && '★ '}{title(f)}</strong>
        <small><InstallStatus file={f} /> {f.personal?.grade && t[f.personal.grade] + ' · '}{f.path}</small>
      </Button>)}</aside>
      <article>
        <select aria-label={t.variants} value={file.id} onChange={e => { search(''); setFilter(''); setGrade(''); setCategory(''); select(e.target.value); }}>
          {library.files.filter(f => f.model === file.model).map(f =>
            <option key={f.id} value={f.id}>{f.path} · {f.sha256.slice(0, 10)}</option>)}
        </select>
        <Details key={[file.id, file.revision, file.available].join(':')} file={file} install={install} act={act} busy={busy} ready={!!library.podReady && !stale}
          connection={library.podReady || library.podIssue ? <LoraPod issue={library.podIssue} refresh={refresh} /> : null} />
      </article>
    </div> : <p>{t.empty}</p>}
  </section>;
}

function Details({ file, install, act, busy, ready, connection }: {
  connection: React.ReactNode;
  file: LoraEntry; install: (file: LoraEntry) => Promise<void>; act: Action; busy: boolean; ready: boolean;
}) {
  const t = useLoraCopy();
  const [testing, test] = useState<{ prompt: string; insert: boolean }>();

  const notes = useRef<HTMLTextAreaElement>(null);
  const [edits, change] = useState<LoraNotes>();
  const [generating, lock] = useState(false);
  const unavailable = !file.installed || !ready || !file.available || !file.compatible || busy || installing(file) || generating;
  const [saved, setSaved] = useState(false);
  const original = file.personal ?? { name: '', description: '', notes: '', tags: '', favorite: false, example: '' };
  const personal = edits ?? original;
  const [gallery, load] = useState(false);
  const [blur, obscure] = useState(true);
  const example = exampleFor(file, personal.example);
  const cover = file.results.find(r => r.take === personal.cover) ?? file.results.find(r => r.render.comparison?.arm !== 'A');
  const patch = (values: Partial<LoraNotes>) => change(previous => ({ ...(previous ?? original), ...values }));
  async function save() {
    if (await act('notes', { id: file.id, revision: file.revision, personal })) {
      change(current => current === edits ? undefined : current);
      setSaved(true);
    }
  }
  return <>
    <div className="lr-row"><h2>{file.title || file.path}</h2>
      <InstallStatus file={file} detail />
      {!file.available ? t.unavailable : !file.compatible ? t.incompatible :
        <Button variant="plain" data-testid="lora-install" disabled={!ready || busy || installing(file)} onClick={() => install(file)}>
          {file.progress?.phase === 'failed' && file.revision !== 'local' ? t.retry : file.installed || file.revision === 'local' ? t.verify : t.download}
        </Button>}
      <Button variant="plain" className="primary" data-testid="quick-test" disabled={unavailable}
        onClick={() => test({ prompt: example, insert: false })}>{t.test.open}</Button>
      <span role="status">{edits ? t.unsaved : saved ? t.saved : ''}</span>
      <Button variant="plain" aria-pressed={personal.favorite} onClick={() => patch({ favorite: !personal.favorite })}>★ {t.favorite}</Button>
    </div>
    {connection || (!ready && t.config)}
    {testing && <LoraQuickTest file={file} example={testing.prompt} insertTriggers={testing.insert} strength={personal.strength ?? 1} refresh={() => act()}
      close={rate => { test(undefined); if (rate) requestAnimationFrame(() => notes.current?.focus()); }} />}
    <LoraDraftPanel file={file} lock={lock} patch={patch} busy={busy} />
    <small>{file.revision === 'local' ? 'RunPod' : 'Sentinel7/h3'} · {t.license} {file.license || t.unknown} · {(file.size / 1048576).toFixed(1)} MiB</small>
    <details><summary>{t.source}</summary><code>{file.revision} / {file.path}<br />SHA256 {file.sha256}</code></details>
    <div className="lr-row">{file.tags.map(tag => <small key={tag}>{tag}</small>)}</div>
    <p>{t.triggers} · <code>{file.triggers.join(', ') || t.unknown}</code></p>

    {cover && <video key={cover.take} controls preload="metadata" src={api.getAssetFileUrl(cover.project, cover.asset)} />}
    <form onSubmit={e => { e.preventDefault(); if (!busy && !generating) void save(); }}>
      <div className="lr-row">{t.grade}
        {grades.map(g => <Button variant="plain" type="button" key={g} aria-pressed={personal.grade === g} onClick={() => patch({ grade: g })}>{t[g]}</Button>)}
        <Button variant="plain" type="button" onClick={() => patch({ grade: undefined })}>{t.clear}</Button>
      </div>
      <label>{t.notes}<textarea ref={notes} name="notes" value={personal.notes} onChange={e => patch({ notes: e.target.value })} /></label>
      {(['name', 'description', 'tags', 'example'] as const).map(key => <label key={key}>{t[key]}
        <textarea readOnly={generating} name={key} rows={key === 'description' ? 3 : 1} value={personal[key]} placeholder={key === 'example' ? example : ''}
          onChange={e => patch({ [key]: e.target.value })} />
      </label>)}
      <LoraExample text={example} fallback={!personal.example.trim()} />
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
      <Button variant="plain" disabled={busy} onClick={() => patch({ cover: r.take })}>{t.cover}</Button>
      <Button variant="plain" disabled={busy} data-testid="remove-result" onClick={async () => {
        if (!window.confirm(t.removeConfirm)) return;
        if (await act('remove-result', { id: file.id, revision: file.revision, take: r.take })) {
          change(current => current?.cover === r.take ? { ...current, cover: undefined } : current);
        }
      }}>{t.removeResult}</Button>
      {r.render.prompt && <details className="lr-history">
        <summary>{t.h3.final}</summary>
        <pre>{r.render.prompt}</pre>
        <Button variant="plain" disabled={unavailable} data-testid="reuse-prompt" onClick={() => test(r.quick ?? {
          prompt: r.render.prompt.replace(/^<Picture 1>(?: guides character identity|, <Picture 2> guide distinct character identities together in the same scene)\.\nUse these as references, not as sequential frames\.\n\n/, ''),
          insert: false,
        })}>{t.test.reuse}</Button>
      </details>}
    </div>)}
  </>;
}
