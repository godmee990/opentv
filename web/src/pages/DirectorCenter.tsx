import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { appendDirection, directorLimit, directorProfiles, validDirection, type DirectorProfile, type DirectorPrompts, type DirectorSettings } from '@shared/director-center';
import { ApiError } from '../api/job-poll';
import { loadDirectorSettings, saveDirectorSettings } from '../api/director-center';
import { directorCopy } from '../i18n/director-center';
import { useI18n } from '../store/useI18n';
import { useAppStore } from '../store/useAppStore';
import { DirectorLibrary } from './DirectorLibrary';
import { DirectorBench, H3Editor } from './DirectorTools';
import './director-center.css';

export default function DirectorCenter() {
  const title = useI18n().lora.directorCenter;
  const t = useAppStore(state => directorCopy[state.locale]);
  const root = useAppStore(state => state.health?.projectsDir);
  const [tab, setTab] = useState('director');
  const [version, invalidate] = useState(0);
  const onSaved = () => invalidate(value => value + 1);
  return <section className="dc-page" data-testid="director-center">
    <h1 className="otv-page-title">{title}</h1>
    <p>{t.intro}</p>
    <div className="dc-tabs">
      {(['director', 'scripts', 'h3', 'bench'] as const).map(id => <Button key={id} variant="plain" aria-pressed={tab === id}
        data-testid={'center-' + id} onClick={() => setTab(id)}>{t[id]}</Button>)}
    </div>
    <PromptEditor onSaved={onSaved} profiles={directorProfiles} scripts={false} active={tab === 'director'} />
    <PromptEditor onSaved={onSaved} profiles={['general', 'sensitive'] as const} scripts active={tab === 'scripts'} />
    <H3Editor key={root} root={root} onSaved={onSaved} active={tab === 'h3'} />
    <DirectorBench key={'bench-' + root} version={version} active={tab === 'bench'} />
  </section>;
}

function PromptEditor<K extends DirectorProfile>({ profiles, scripts, active, onSaved }: {
  profiles: readonly K[]; scripts: boolean; active: boolean; onSaved: () => void;
}) {
  const copy = useAppStore(state => directorCopy[state.locale]);
  const t = scripts ? {
    ...copy, titles: { ...copy.titles, ...copy.scriptCopy.titles },
    hints: { ...copy.hints, ...copy.scriptCopy.hints }, notes: { ...copy.notes, ...copy.scriptCopy.notes },
  } : copy;
  const [key, select] = useState<K>(profiles[0]);
  const [saved, setSaved] = useState<DirectorSettings<K>>();
  const [draft, setDraft] = useState<DirectorPrompts<K>>();
  const [status, setStatus] = useState<'loading' | 'load' | 'ready' | 'saving' | 'saved' | 'failed' | 'conflict'>('loading');
  const [history, setHistory] = useState<Partial<Record<DirectorProfile, { before: string; after: string }[]>>>({});
  const [version, reload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadDirectorSettings<K>(controller.signal, scripts).then(result => {
      if (controller.signal.aborted) return;
      setSaved(result);
      setDraft(result.prompts);
      setHistory({});
      setStatus('ready');
    }).catch(() => {
      if (!controller.signal.aborted) setStatus('load');
    });
    return () => controller.abort();
  }, [version, scripts]);

  const busy = status === 'saving' || status === 'loading';
  const changed = (id: K) => draft?.[id] !== saved?.prompts[id];
  const dirty = profiles.some(changed);
  const valid = profiles.every(id => draft && validDirection(draft[id]));
  const change = (value: string) => {
    if (!draft || busy) return;
    setDraft({ ...draft, [key]: value });
    if (status !== 'conflict' && status !== 'load') setStatus('ready');
  };
  const steps = history[key] ?? [];
  const previous = steps.at(-1);
  const apply = (after: string) => {
    if (!draft || busy) return;
    setHistory({ ...history, [key]: [...steps, { before: draft[key], after }] });
    change(after);
  };
  const save = async () => {
    if (!saved || !draft || !valid || busy) return;
    setStatus('saving');
    try {
      const result = await saveDirectorSettings({ revision: saved.revision, prompts: draft }, scripts);
      setSaved(result);
      setDraft(result.prompts);
      setHistory({});
      onSaved();
      setStatus('saved');
    } catch (error) {
      setStatus(error instanceof ApiError && error.status === 409 ? 'conflict' : 'failed');
    }
  };
  if (!active) return null;
  const blocked = status === 'load' || status === 'conflict';
  return <>
    <div className="dc-row">
      {profiles.map(id => <Button key={id} variant="plain" aria-pressed={key === id}
        data-testid={'profile-' + id} onClick={() => select(id)}>
        {t.titles[id]}{changed(id) && <span className="dc-dot" aria-label={t.changed} />}
      </Button>)}
    </div>
    {status === 'loading' && <p role="status">{t.loading}</p>}
    {blocked && <div className="dc-row" role="alert">{t[status]}
      <Button variant="plain" onClick={() => {
        if (dirty && !window.confirm(t.confirm)) return;
        setStatus('loading');
        reload(v => v + 1);
      }}>{t.reload}</Button>
    </div>}
    {saved && draft && <div className="dc-workspace">
      <div className="dc-card">
        <div className="dc-row">
          <label htmlFor="director-input">{key === 'shot' ? t.edit : t.direction}</label>
          <span className="dc-state">{changed(key) ? t.changed : saved.defaults[key] === draft[key] ? t.builtin : t.custom}</span>
        </div>
        <p>{t.hints[key]}</p>
        <textarea key={key} id="director-input" value={draft[key]} spellCheck={false} disabled={busy}
          aria-invalid={!validDirection(draft[key])} onChange={e => change(e.target.value)} />
        <div className="dc-info">
          <small>{!draft[key].trim() ? t.empty : validDirection(draft[key]) ? t.notes[key] : t.invalidDraft}</small>
          <small>{draft[key].length} / {directorLimit}</small>
        </div>
        <details className="dc-notes">
          <summary>{t.toolbox}</summary>
          <p>{t.append}</p>
          {t.examples.map(([name, note]) => <div className="dc-note" key={name}>
            <Button variant="plain" disabled={busy || draft[key].includes(note) || draft[key].length > directorLimit || !validDirection(appendDirection(draft[key], note))}
              onClick={() => apply(appendDirection(draft[key], note))}>{'+ ' + name}</Button>
            <span>{note}</span>
          </div>)}
        </details>
        <div className="dc-row dc-actions">
          <Button variant="plain" disabled={busy || draft[key] === saved.defaults[key]} data-testid="director-reset"
            onClick={() => { if (!changed(key) || window.confirm(t.discardConfirm)) apply(saved.defaults[key]); }}>{t.reset}</Button>
          <Button variant="plain" disabled={busy || !changed(key)} onClick={() => {
            if (window.confirm(t.discardConfirm)) apply(saved.prompts[key]);
          }}>{t.cancel}</Button>
          {previous && <Button variant="plain" data-testid="director-undo" disabled={busy} onClick={() => {
            if (previous.after !== draft[key] && !window.confirm(t.undoConfirm)) return;
            setHistory({ ...history, [key]: steps.slice(0, -1) });
            change(previous.before);
          }}>{t.undo}</Button>}
          {status === 'saved' && <span role="status">{t.saved}</span>}
          {status === 'failed' && <span role="alert">{t.failed}</span>}
          <Button className="dc-save" data-testid="director-save" disabled={!dirty || !valid || blocked || busy}
            onClick={save}>{status === 'saving' ? t.saving : t.save}</Button>
        </div>
      </div>
      <DirectorLibrary scripts={scripts} key={key} profile={key} draft={draft[key]} builtin={saved.defaults[key]} busy={busy} apply={apply} />
    </div>}
  </>;
}
