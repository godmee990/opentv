import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState } from 'react';
import { draftModel, type LoraDraft, type LoraDraftError, type LoraEntry } from '@shared/lora';
import type { LabModel } from '@shared/model-lab';
import { generateLoraDraft } from '../api/lora';
import { modelLab } from '../api/model-lab';
import { useI18n } from '../store/useI18n';

type State = { phase: 'idle' | 'loading' | 'choosing' | 'generating' }
  | { phase: 'error'; error: LoraDraftError }
  | { phase: 'ready'; draft: LoraDraft };
const fields = ['name', 'description', 'tags', 'example'] as const;

export function LoraDraftPanel({ file, personal, patch, busy }: {
  file: LoraEntry; personal: LoraDraft; patch: (values: Partial<LoraDraft>) => void; busy: boolean;
}) {
  const { lora: t, modelLab: lab } = useI18n();
  const d = t.draft;
  const [state, setState] = useState<State>({ phase: 'idle' });
  const [models, setModels] = useState<LabModel[]>([]);
  const [filter, search] = useState('');
  const [model, select] = useState('');
  const [copied, setCopied] = useState<string>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  if (!file.available || !file.compatible || file.revision === 'local') {
    return <p><small>{d.open} · {d.changed}</small></p>;
  }

  function close() {
    pending.current?.abort();
    pending.current = null;
    setState({ phase: 'idle' });
    setModels([]);
    setCopied(undefined);
    search('');
    select('');
  }

  async function run() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    try {
      if (!models.length) {
        setState({ phase: 'loading' });
        const catalog = await modelLab.models(signal);
        if (signal.aborted) return;
        const choices = catalog.models.filter(draftModel).sort((a, b) => Number(b.free) - Number(a.free) || a.id.localeCompare(b.id));
        if (!catalog.configured || !choices.length) {
          setState({ phase: 'error', error: catalog.configured ? 'unsupported' : 'configure' });
          return;
        }
        setModels(choices);
        setState({ phase: 'choosing' });
        return;
      }
      setState({ phase: 'generating' });
      const result = await generateLoraDraft({ id: file.id, revision: file.revision, model }, signal);
      if (signal.aborted) return;
      setState('draft' in result ? { phase: 'ready', draft: result.draft } : { phase: 'error', error: result.error });
    } catch {
      if (!signal.aborted) setState({ phase: 'error', error: 'network' });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const visible = models.filter(m => (m.id + ' ' + m.name).toLowerCase().includes(filter.trim().toLowerCase()));
  const selected = models.find(m => m.id === model);
  const price = selected?.free ? lab.free : selected?.prices ? selected.prices.join(' / ') + ' ' + lab.price : d.pricing;
  const generating = state.phase === 'generating';
  const draft = state.phase === 'ready' ? state.draft : undefined;
  const empty = fields.filter(key => !personal[key].trim() && draft?.[key].trim());
  return <section className="lr-card lr-draft" aria-label={d.open}>
    <div className="lr-row">
      {draft ? <>
        <strong>OpenRouter · {model}</strong>
        <Button variant="plain" className="primary" disabled={busy || !empty.length}
          onClick={() => patch(Object.fromEntries(empty.map(key => [key, draft[key]])))}>{d.empty}</Button>
      </> : <>
        {!!models.length && <>
          <input type="search" placeholder={lab.search} aria-label={lab.search} disabled={generating} value={filter}
            onChange={e => { search(e.target.value); select(''); setState({ phase: 'choosing' }); }} />
          <select aria-label={d.model} value={model} disabled={generating}
            onChange={e => { select(e.target.value); setState({ phase: 'choosing' }); }}>
            <option value="">{visible.length ? d.model : lab.noMatch}</option>
            {visible.map(m => <option key={m.id} value={m.id}>{m.free && lab.free + ' · '}{m.id}</option>)}
          </select>
        </>}
        <Button variant="plain" className="primary" onClick={run}
          disabled={busy || generating || state.phase === 'loading' || (!!models.length && !model)}>
          {state.phase === 'loading' ? d.loading : generating ? d.generating : models.length ? d.submit : d.open}
        </Button>
      </>}
      {state.phase !== 'idle' && <Button variant="plain" onClick={close}>{draft ? d.discard : d.cancel}</Button>}
    </div>
    {selected && !draft && <strong>{price}</strong>}
    <small>{draft ? d.review : 'OpenRouter · ' + d.cost + ' ' + d.stop}</small>
    {state.phase === 'error' && <p role="alert">{d[state.error] || d.network}</p>}
    {draft && <>
      {fields.map(key => {
        const applied = personal[key] === draft[key];
        const action = applied ? d.applied : personal[key].trim() ? d.replace : d.use;
        return <div className="lr-row" key={key}>
          <label>{t[key]}<textarea rows={key === 'description' || key === 'example' ? 2 : 1} value={draft[key]}
            onChange={e => setState({ phase: 'ready', draft: { ...draft, [key]: e.target.value } })} /></label>
          <Button variant="plain" aria-label={action + ' ' + t[key]} disabled={busy || applied || !draft[key].trim()}
            onClick={() => patch({ [key]: draft[key] })}>{action}</Button>
        </div>;
      })}
      <Button variant="plain" disabled={!draft.example.trim()} onClick={async () => {
        try {
          await navigator.clipboard.writeText(draft.example);
          setCopied(draft.example);
        } catch {
          setCopied('');
        }
      }}>{copied === '' ? lab.copyFailed : copied === draft.example ? t.copied : t.copy}</Button>
    </>}
  </section>;
}
