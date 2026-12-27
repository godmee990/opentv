import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState } from 'react';
import { RequestDetails, useRequestCopy } from './TextDiagnostics';
import { shotSystem, suggestionModel, suggestionModelId, type LoraSuggestion, type ShotConnection } from '@shared/lora';
import type { LabModel } from '@shared/model-lab';
import { modelLab } from '../api/model-lab';
import { localPreferences } from '../store/preferences';
import { checkShotConnection, suggestShot } from '../api/lora';
import { useLoraCopy } from './useLoraCopy';

const modelKey = 'lora.suggestionModel';
type Menu = { phase: 'idle' | 'loading' }
  | { phase: 'choosing'; models: LabModel[]; filter: string }
  | { phase: 'error'; error: 'network' | 'configure' };

function readChoice() {
  try {
    return { model: localPreferences().get(modelKey) ?? suggestionModel, storageError: false };
  } catch {
    return { model: suggestionModel, storageError: true };
  }
}

export function LoraShotSuggestion({ prompt, edit }: { prompt: string; edit: (text: string) => void }) {
  const t = useLoraCopy();
  const lab = useRequestCopy();
  const [menu, setMenu] = useState<Menu>({ phase: 'idle' });
  const [{ model, storageError }, choose] = useState(readChoice);
  const [selected, setSelected] = useState<LabModel>();
  const q = t.test;
  const [answer, show] = useState<LoraSuggestion>();
  const [connection, setConnection] = useState<ShotConnection | 'checking'>();
  const checking = connection === 'checking';
  const messages = { ...q, ...t.draft, invalid: q.invalid, pending: q.pending, unsupported: q.unsupported };
  const [source, save] = useState('');
  const [waiting, setWaiting] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function openMenu() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setMenu({ phase: 'loading' });
    try {
      const catalog = await modelLab.models(controller.signal);
      if (controller.signal.aborted) return;
      if (!catalog.configured) {
        setMenu({ phase: 'error', error: 'configure' });
        return;
      }
      const models = catalog.models.filter(m => suggestionModelId(m.id)).sort((a, b) => a.id.localeCompare(b.id));
      setSelected(models.find(m => m.id === model));
      setMenu({ phase: 'choosing', models, filter: '' });
    } catch {
      if (!controller.signal.aborted) setMenu({ phase: 'error', error: 'network' });
    } finally {
      active.current = null;
    }
  }

  function selectModel(choice: LabModel) {
    try {
      localPreferences().set(modelKey, choice.id);
      choose({ model: choice.id, storageError: false });
    } catch {
      choose({ model: choice.id, storageError: true });
    }
    setSelected(choice);
    setMenu({ phase: 'idle' });
    show(undefined);
    setConnection(undefined);
  }

  async function checkConnection() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setConnection('checking');
    try {
      const status = await checkShotConnection(controller.signal);
      if (!controller.signal.aborted) setConnection(status);
    } catch {
      if (!controller.signal.aborted) setConnection('network');
    } finally {
      active.current = null;
    }
  }

  async function generate() {
    if (active.current || !prompt.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    save(prompt);
    setConnection(undefined);
    show(undefined);
    setWaiting(true);
    try {
      const result = await suggestShot({ prompt, model, showDenial: true }, controller.signal);
      if (!controller.signal.aborted) show(result);
    } catch {
      if (!controller.signal.aborted) show({ error: 'network' });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setWaiting(false);
    }
  }
  const visible = menu.phase === 'choosing' ? menu.models.filter(m =>
    (m.id + ' ' + m.name).toLowerCase().includes(menu.filter.trim().toLowerCase())) : [];
  const price = (m: LabModel) => m.free ? lab.free : m.prices ? m.prices.join(' / ') + ' ' + lab.price : t.draft.pricing;
  return <>
    <div className="lr-row">
      <label htmlFor="lr-quick-prompt">{t.example}</label>
      <Button variant="plain" data-testid="suggest-shot" disabled={checking || waiting || menu.phase === 'loading' || menu.phase === 'choosing' || !prompt.trim() || prompt.length > 10000} onClick={generate}>
        {waiting ? q.suggesting : q.suggest}
      </Button>
      <Button variant="plain" data-testid="shot-model" aria-expanded={menu.phase === 'choosing'} aria-label={q.model} disabled={checking || waiting || menu.phase === 'loading'}
        onClick={() => menu.phase === 'choosing' ? setMenu({ phase: 'idle' }) : openMenu()}>
        {menu.phase === 'loading' ? t.draft.loading : 'OpenRouter · ' + model}
      </Button>
    </div>
    {menu.phase === 'choosing' && <div className="lr-draft">
      <div className="lr-row">
        <input type="search" aria-label={lab.search} placeholder={lab.search} value={menu.filter}
          onChange={e => setMenu({ ...menu, filter: e.target.value })} />
        <select aria-label={q.model} value="" onChange={e => {
          const choice = visible.find(m => m.id === e.target.value);
          if (choice) selectModel(choice);
        }}>
          <option value="">{visible.length ? q.model : lab.noMatch}</option>
          {visible.map(m => <option key={m.id} value={m.id}>{m.id} · {m.name} · {price(m)}</option>)}
        </select>
        <Button variant="plain" onClick={() => setMenu({ phase: 'idle' })}>{t.draft.cancel}</Button>
      </div>
      {!selected && <p role="alert">{t.draft.unavailable}</p>}
    </div>}
    {selected && <small>{price(selected)}</small>}
    {storageError && <p role="alert">{lab.storage}</p>}
    {menu.phase === 'error' && <p role="alert">{t.draft[menu.error]}</p>}
    <small>{q.suggestionCost}</small>
    {answer && ('error' in answer
      ? <div>
        <p role="alert">
          {answer.diagnostics?.http && answer.diagnostics.http >= 400 && <>HTTP {answer.diagnostics.http} · </>}
          {answer.diagnostics?.reason && !['invalid', 'rate'].includes(answer.diagnostics.reason)
            ? lab.errors[answer.diagnostics.reason] : messages[answer.error]}
        </p>
        <Button variant="plain" data-testid="check-shot" disabled={checking || menu.phase === 'loading' || menu.phase === 'choosing'} onClick={checkConnection}>
          {checking ? q.checking : q.check}
        </Button>
        {connection && !checking && <p role="status">{messages[connection]}</p>}
      </div>
      : <section className="lr-suggestion" aria-live="polite">
        <pre>{answer.suggestion}</pre>
        {prompt === answer.suggestion
          ? <Button variant="plain" data-testid="undo-shot" onClick={() => edit(source)}>{q.undo}</Button>
          : <Button variant="plain" data-testid="apply-shot" disabled={prompt !== source} onClick={() => edit(answer.suggestion)}>{q.apply}</Button>}
      </section>)}
    {answer?.diagnostics && <RequestDetails data={answer.diagnostics} system={answer.system ?? shotSystem} user={source.trim()}
      denialEvidence={'error' in answer ? answer.denialEvidence : undefined}
      upstreamMessage={'error' in answer ? answer.upstreamMessage : undefined} />}
  </>;
}
