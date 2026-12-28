import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { presetLimit, presetNameKey, validPresetName } from '@shared/director-center';
import { sectionKeys, sectionRegistry, type H3Library, type H3Treatment, type Templates } from '@shared/h3-sections';
import { h3Presets } from '../api/director-center';
import { ApiError } from '../api/job-poll';
import { directorCopy } from '../i18n/director-center';
import { useAppStore } from '../store/useAppStore';

export function H3Versions({ treatment, draft, saved, valid, busy, apply }: {
  treatment: H3Treatment; draft: Templates; saved: Templates; valid: boolean; busy: boolean; apply: (next: Templates) => void;
}) {
  const t = useAppStore(state => directorCopy[state.locale]);
  const [library, setLibrary] = useState<H3Library>();
  const [name, setName] = useState('');
  const [selected, select] = useState('');
  const [error, setError] = useState<'libraryError' | 'stale'>();
  const [writing, setWriting] = useState(false);
  const [version, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    h3Presets(undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setLibrary(data);
      setError(undefined);
    }, () => { if (!controller.signal.aborted) setError('libraryError'); });
    return () => controller.abort();
  }, [version]);
  const items = library?.items.filter(item => item.treatment === treatment) ?? [];
  const preset = items.find(item => item.id === selected);
  const builtin = selected === 'builtin';
  const target = preset?.templates ?? (builtin ? sectionRegistry : saved);
  const differences = sectionKeys.filter(key => draft[key] !== target[key]);
  const issue = items.length >= presetLimit ? t.limit : !validPresetName(name) ? t.invalidName :
    items.some(item => presetNameKey(item.name) === presetNameKey(name)) ? t.duplicate : '';
  async function write(remove?: string) {
    if (!library || writing || error || (remove && !window.confirm(t.deleteConfirm))) return;
    setWriting(true);
    try {
      const data = await h3Presets({ revision: library.revision, treatment, ...(remove ? { remove } : { name, templates: draft }) });
      setLibrary(data);
      select(remove ? '' : data.items.at(-1)!.id);
      if (!remove) setName('');
    } catch (reason) {
      setError(reason instanceof ApiError && reason.status === 409 ? 'stale' : 'libraryError');
    } finally {
      setWriting(false);
    }
  }
  return <details className="dc-versions" data-testid="h3-versions">
    <summary>{t.compare} · {differences.length} / 6</summary>
    <p>{t.libraryHint}</p>
    <div className="dc-row">
      <input value={name} aria-label={t.name} placeholder={t.name} disabled={writing} onChange={e => setName(e.target.value)} />
      <Button variant="plain" data-testid="h3-create" disabled={busy || !library || writing || !!error || !!issue || !valid}
        onClick={() => write()}>{t.snapshot}</Button>
    </div>
    {(name || items.length >= presetLimit) && issue && <small>{issue}</small>}
    {error && <div role="alert">{t[error]} <Button variant="plain" onClick={() => reload(version + 1)}>{t.retry}</Button></div>}
    <div className="dc-row">
      <select value={selected} aria-label={t.compare} disabled={writing} onChange={e => select(e.target.value)}>
        <option value="">{t.saved} · {t[treatment]}</option>
        <option value="builtin">{t.builtin}</option>
        {items.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select>
      {preset && <Button variant="plain" data-testid="h3-remove" disabled={writing || !!error} onClick={() => write(preset.id)}>{t.remove}</Button>}
    </div>
    {!differences.length && <small>{t.same}</small>}
    {differences.map(key => <section key={key}>
      <strong>{t.sections[sectionKeys.indexOf(key)]}</strong>
      <div className="dc-diff"><div>{preset?.name ?? (builtin ? t.builtin : t.saved)}<pre>{target[key]}</pre></div><div>{t.draft}<pre>{draft[key]}</pre></div></div>
    </section>)}
    <Button variant="plain" data-testid="h3-apply" disabled={busy || writing || !differences.length} onClick={() => {
      if (window.confirm(t.replaceConfirm)) apply(target);
    }}>{t.replace}</Button>
  </details>;
}
