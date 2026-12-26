import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState } from 'react';
import { suggestionModel, type LoraSuggestion } from '@shared/lora';
import { suggestShot } from '../api/lora';
import { useI18n } from '../store/useI18n';

export function LoraShotSuggestion({ prompt, edit }: { prompt: string; edit: (text: string) => void }) {
  const t = useI18n().lora;
  const q = t.test;
  const [answer, show] = useState<LoraSuggestion>();
  const [source, save] = useState('');
  const [waiting, setWaiting] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function generate() {
    if (active.current || !prompt.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    save(prompt);
    show(undefined);
    setWaiting(true);
    try {
      const result = await suggestShot(prompt, controller.signal);
      if (!controller.signal.aborted) show(result);
    } catch {
      if (!controller.signal.aborted) show({ error: 'network' });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setWaiting(false);
    }
  }
  return <>
    <div className="lr-row">
      <label htmlFor="lr-quick-prompt">{t.example}</label>
      <Button variant="plain" data-testid="suggest-shot" disabled={waiting || !prompt.trim() || prompt.length > 10000} onClick={generate}>
        {waiting ? q.suggesting : q.suggest}
      </Button>
      <small>OpenRouter · {answer && 'model' in answer ? answer.model : suggestionModel}</small>
    </div>
    <small>{q.suggestionCost}</small>
    {answer && ('error' in answer
      ? <p role="alert">{answer.error === 'unsupported' || answer.error === 'invalid' || answer.error === 'pending' ? q[answer.error] : t.draft[answer.error]}</p>
      : <section className="lr-suggestion" aria-live="polite">
        <pre>{answer.suggestion}</pre>
        {prompt === answer.suggestion
          ? <Button variant="plain" data-testid="undo-shot" onClick={() => edit(source)}>{q.undo}</Button>
          : <Button variant="plain" data-testid="apply-shot" disabled={prompt !== source} onClick={() => edit(answer.suggestion)}>{q.apply}</Button>}
      </section>)}
  </>;
}
