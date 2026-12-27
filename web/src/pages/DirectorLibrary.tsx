import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { appendDirection, directorLimit, validDirection, presetLimit, presetNameKey, validPresetName, type DirectorProfile, type PresetChange, type PresetLibrary } from '@shared/director-center';
import { directorPresets } from '../api/director-center';
import { ApiError } from '../api/job-poll';
import { directorCopy } from '../i18n/director-center';
import { directorCatalog } from '../i18n/director-library';
import { useAppStore } from '../store/useAppStore';

type Props = {
  scripts: boolean;
  profile: DirectorProfile;
  draft: string;
  builtin: string;
  busy: boolean;
  apply: (text: string) => void;
};
const modes = ['preset', 'style', 'action'] as const;
const categories = ['all', 'motion', 'acting', 'pair', 'blocking'] as const;

export function DirectorLibrary({ scripts, profile, draft, builtin, busy, apply }: Props) {
  const locale = useAppStore(state => state.locale);
  const t = directorCopy[locale];
  const [mode, setMode] = useState<typeof modes[number]>('preset');
  const [category, setCategory] = useState('all');
  const [query, search] = useState('');
  const [selection, select] = useState('');
  const [library, setLibrary] = useState<PresetLibrary>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'stored' | 'libraryError' | 'stale'>('loading');
  const [version, refresh] = useState(0);
  const [form, setForm] = useState<'create' | 'rename'>();
  const [name, setName] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    directorPresets(scripts, undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setLibrary(result);
      setStatus('ready');
    }).catch(() => {
      if (!controller.signal.aborted) setStatus('libraryError');
    });
    return () => controller.abort();
  }, [version, scripts]);

  const personal = library?.items.filter(item => item.profile === profile) ?? [];
  const entries = directorCatalog[locale].filter(item => {
    if (mode === 'preset') return item.category === mode;
    if (item.category === 'preset' || (mode === 'style') !== (item.category === 'style')) return false;
    const words = [item.label, item.tags, item.note, t[item.category]].join(' ').toLowerCase();
    return (mode === 'style' || category === 'all' || category === item.category) && query.trim().toLowerCase().split(/\s+/).every(word => words.includes(word));
  });
  const full = mode === 'preset';
  const custom = full ? personal.find(item => item.id === selection) : undefined;
  const stock = entries.find(item => item.id === selection) ?? entries[0];
  const preview = custom?.prompt ?? (full ? builtin + '\n' + stock.note : stock?.note);
  const next = full ? preview : appendDirection(draft, preview);
  const warning = !full && preview && draft.includes(preview) ? t.included : !full && draft.length > directorLimit ? t.invalidDraft : next?.length > directorLimit ? t.overflow : '';
  const atLimit = personal.length >= presetLimit;
  const key = validPresetName(name) ? presetNameKey(name) : '';
  const duplicate = !!key && (personal.some(item =>
    (form !== 'rename' || item.id !== selection) && presetNameKey(item.name) === key) ||
    directorCatalog[locale].some(item => item.category === 'preset' && presetNameKey(item.label) === key));
  const failed = status === 'libraryError' || status === 'stale';
  const locked = busy || failed || status === 'loading' || status === 'saving';
  const valid = validDirection(draft);

  async function save(edit: PresetChange) {
    if (locked) return;
    setStatus('saving');
    try {
      const result = await directorPresets(scripts, edit);
      setLibrary(result);
      select(edit.action === 'create' ? result.items.at(-1)!.id : edit.action === 'delete' ? '' : edit.id);
      setMode('preset');
      setForm(undefined);
      setStatus('stored');
    } catch (error) {
      setStatus(error instanceof ApiError && error.status === 409 ? 'stale' : 'libraryError');
    }
  }

  return <aside className="dc-library dc-card">
    <div className="dc-row">
      {modes.map(id => <Button key={id} variant="plain" aria-pressed={mode === id} data-testid={'library-' + id}
        disabled={!!form || status === 'saving'} onClick={() => { setMode(id); search(''); select(''); }}>{t[id]}</Button>)}
    </div>
    <small>{full ? t.libraryHint : t.noteHint}</small>
    {!full && <>
      <input type="search" aria-label={t.search} placeholder={t.search} value={query} onChange={e => search(e.target.value)} />
      <small role="status">{t.results} · {entries.length}</small>
      {mode === 'action' && <select aria-label={t.all} value={category} onChange={e => setCategory(e.target.value)}>
        {categories.map(id => <option key={id} value={id}>{t[id]}</option>)}
      </select>}
    </>}
    {preview ? <>
      <select data-testid="library-choice" aria-label={t[mode]} value={custom?.id ?? stock.id}
        disabled={!!form || status === 'saving'} onChange={e => select(e.target.value)}>
        {full && personal.length > 0 && <optgroup label={t.mine}>
          {personal.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </optgroup>}
        <optgroup label={full ? t.stock : t[mode]}>
          {entries.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </optgroup>
      </select>
      <div className="dc-preview">
        <small>{t.preview} · {custom ? t.mine : stock.tags}</small>
        {full && !custom && <p>{stock.note}</p>}
        <div tabIndex={0}>{preview}</div>
      </div>
      {warning && <small role="status">{warning}</small>}
      <Button variant="plain" data-testid="library-apply" disabled={busy || (failed && !!custom) || !!form || !!warning || !validDirection(next) || next === draft || status === 'saving'}
        onClick={() => { if (!full || !draft || window.confirm(t.replaceConfirm)) apply(next); }}>
        {full ? t.replace : t.add}
      </Button>
    </> : <small role="status">{t.none}</small>}
    <div className="dc-library-actions">
      {failed && <div role="alert">{t[status]} <Button variant="plain" onClick={() => {
        if (form === 'rename') setForm(undefined);
        setStatus('loading');
        refresh(v => v + 1);
      }}>{t.retry}</Button></div>}
      {atLimit && <small role="status">{t.limit}</small>}
      {library && (form ? <form className="dc-row" onSubmit={event => {
        event.preventDefault();
        if (locked || duplicate || !key) return;
        const revision = library.revision;
        if (form === 'create' && valid && !atLimit) void save({ action: 'create', revision, profile, name, prompt: draft });
        if (form === 'rename' && custom) void save({ action: 'rename', revision, profile, name, id: custom.id });
      }}>
        <input autoFocus aria-label={t.name} placeholder={t.name} value={name}
          disabled={locked} onChange={e => setName(e.target.value)} />
        {name && !key && <small role="alert">{t.invalidName}</small>}
        {duplicate && <small role="alert">{t.duplicate}</small>}
        <Button variant="plain" type="submit" disabled={locked || duplicate || !key ||
          (form === 'create' ? !valid || atLimit : !custom || custom.name === name.trim())}>{t[form]}</Button>
        <Button variant="plain" type="button" disabled={status === 'saving'} onClick={() => setForm(undefined)}>{t.close}</Button>
      </form> : <div className="dc-row">
        <Button variant="plain" data-testid="preset-create" disabled={locked || !valid || atLimit}
          onClick={() => { setName(''); setForm('create'); }}>{t.snapshot}</Button>
        {custom && <>
          <Button variant="plain" data-testid="preset-rename" disabled={locked}
            onClick={() => { setName(custom.name); setForm('rename'); }}>{t.rename}</Button>
          <Button variant="plain" data-testid="preset-update" disabled={locked || !valid || custom.prompt === draft.trim()}
            onClick={() => { if (window.confirm(t.updateConfirm)) void save({
              action: 'update', revision: library.revision, profile, id: custom.id, prompt: draft,
            }); }}>{t.update}</Button>
          <Button variant="plain" data-testid="preset-delete" disabled={locked}
            onClick={() => { if (window.confirm(t.deleteConfirm)) void save({
              action: 'delete', revision: library.revision, profile, id: custom.id,
            }); }}>{t.remove}</Button>
        </>}
      </div>)}
      {(status === 'stored' || status === 'saving' || status === 'loading') && <small role="status">{t[status]}</small>}
    </div>
  </aside>;
}
