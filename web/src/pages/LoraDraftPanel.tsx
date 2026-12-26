import { useRequestCopy } from './TextDiagnostics';
import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState } from 'react';
import { draftModel, type LoraDraft, type LoraDraftError, type LoraEntry } from '@shared/lora';
import type { LabModel } from '@shared/model-lab';
import { generateLoraDraft } from '../api/lora';
import { modelLab } from '../api/model-lab';
import { useI18n } from '../store/useI18n';
import { localPreferences } from '../store/preferences';

const modelKey = 'lora.draftModel';
type State = { phase: 'idle' | 'loading' | 'choosing' | 'generating' }
  | { phase: 'error'; error: LoraDraftError; reason?: import('@shared/openrouter-text').TextFailure };

export function LoraDraftPanel({ file, lock, patch, busy }: {
  file: LoraEntry; lock: (locked: boolean) => void; patch: (values: Partial<LoraDraft>) => void; busy: boolean;
}) {
  const { lora: t } = useI18n();
  const lab = useRequestCopy();
  const d = t.draft;
  const [state, setState] = useState<State>({ phase: 'idle' });
  const [models, setModels] = useState<LabModel[]>([]);
  const [filter, search] = useState('');
  const [model, select] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [storageError, setStorageError] = useState(false);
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
    lock(false);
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
        try {
          const saved = localPreferences().get(modelKey);
          const choice = choices.find(m => m.id === saved);
          setUnavailable(!!saved && !choice);
          select(choice?.id ?? '');
        } catch {
          setStorageError(true);
        }
        setState({ phase: 'choosing' });
        return;
      }
      lock(true);
      setState({ phase: 'generating' });
      const result = await generateLoraDraft({ id: file.id, revision: file.revision, model }, signal);
      if (signal.aborted) return;
      if ('draft' in result) {
        patch(result.draft);
        setState({ phase: 'choosing' });
      } else setState({ phase: 'error', error: result.error, reason: result.diagnostics?.reason });
    } catch {
      if (!signal.aborted) setState({ phase: 'error', error: 'network' });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        lock(false);
      }
    }
  }

  const visible = models.filter(m => (m.id + ' ' + m.name).toLowerCase().includes(filter.trim().toLowerCase()));
  const selected = models.find(m => m.id === model);
  const price = selected?.free ? lab.free : selected?.prices ? selected.prices.join(' / ') + ' ' + lab.price : d.pricing;
  const generating = state.phase === 'generating';
  return <section className="lr-card lr-draft" aria-label={d.open}>
    <div className="lr-row">
      {!!models.length && <>
        <input type="search" placeholder={lab.search} aria-label={lab.search} disabled={generating} value={filter}
          onChange={e => { search(e.target.value); select(''); setState({ phase: 'choosing' }); }} />
        <select aria-label={d.model} value={model} disabled={generating}
          onChange={e => {
            const id = e.target.value;
            select(id);
            setUnavailable(false);
            setState({ phase: 'choosing' });
            try {
              if (id) localPreferences().set(modelKey, id);
            } catch {
              setStorageError(true);
            }
          }}>
          <option value="">{visible.length ? d.model : lab.noMatch}</option>
          {visible.map(m => <option key={m.id} value={m.id}>{m.free && lab.free + ' · '}{m.id}</option>)}
        </select>
      </>}
      <Button variant="plain" className="primary" onClick={run}
        disabled={busy || generating || state.phase === 'loading' || (!!models.length && !model)}>
        {state.phase === 'loading' ? d.loading : generating ? d.generating : models.length ? d.submit : d.open}
      </Button>
      {state.phase !== 'idle' && <Button variant="plain" onClick={close}>{d.cancel}</Button>}
    </div>
    {unavailable && !!models.length && <p role="alert">{d.unavailable}</p>}
    {selected && <strong>{price}</strong>}
    <small>{'OpenRouter · ' + d.cost + ' ' + d.stop}</small>
    {state.phase === 'error' && <p role="alert">{state.reason ? lab.errors[state.reason] : { ...t.test, ...d }[state.error]}</p>}
    {storageError && <p role="alert">{lab.storage}</p>}
  </section>;
}
