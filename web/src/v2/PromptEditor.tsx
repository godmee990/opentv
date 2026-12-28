import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { PromptSlot } from '@shared/v2/prompts';
import { v2 } from '../api/v2';
import { useI18n } from '../store/useI18n';

type Props = {
  slot: PromptSlot;
  update: (slot: PromptSlot) => void;
  setDirty: (value: boolean) => void;
  openLogs: (id: string) => void;
  openTrace: (trace: string) => void;
};

export function PromptEditor({ slot, update, setDirty, openLogs, openTrace }: Props) {
  const t = useI18n().v2;
  const f = t.promptFields;
  const id = slot.slotId;
  const [tab, setTab] = useState<'active' | 'baseline' | 'effective'>('active');
  const [text, setText] = useState(slot.activeText);
  const [note, setNote] = useState(slot.note);
  const [variables, setVariables] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [effective, setEffective] = useState('');
  const [result, setResult] = useState<Awaited<ReturnType<typeof v2.testPrompt>>>();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const dirty = text !== slot.activeText || note !== slot.note;

  function edit(value: string, memo: string) {
    setText(value);
    setNote(memo);
    setDirty(value !== slot.activeText || memo !== slot.note);
    setStatus('');
    setResult(undefined);
  }
  async function run(action: 'save' | 'restore' | 'preview' | 'test') {
    if (action === 'restore' && !window.confirm(t.resetConfirm)) return;
    setBusy(true);
    setStatus('');
    try {
      if (action === 'preview') {
        const preview = await v2.previewPrompt(id, variables);
        setEffective(preview.effectivePrompt);
        setTab('effective');
      } else if (action === 'test') {
        setResult(await v2.testPrompt(id, variables, message));
        update({ ...slot, recentCallCount: slot.recentCallCount + 1 });
      } else {
        const saved = action === 'save' ? await v2.savePrompt(id, text, note) : await v2.resetPrompt(id);
        update(saved);
        setText(saved.activeText);
        setNote(saved.note);
        setDirty(false);
        setResult(undefined);
        setStatus(t.saved);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : t.fail);
    } finally {
      setBusy(false);
    }
  }
  return <fieldset className="v2-editor" disabled={busy}>
    <header>
      <h2 className="otv-sc-page-title">{slot[f.title]}</h2>
      <small>{id} · {t.recent} {slot.recentCallCount} {slot.updatedAt && ' · ' + new Date(slot.updatedAt).toLocaleString()}</small>
    </header>
    <dl>
      <dt>{t.purpose}</dt><dd>{slot[f.purpose]}</dd>
      <dt>{t.triggers}</dt><dd>{slot.triggerEntryPoints.join(' · ')}</dd>
      <dt>{t.inputs}</dt><dd>{slot.inputs.map(input =>
        <span key={input.name} title={input[f.description]}>{input.name === 'context' ? input[f.description] : input.name}
          {' ('}{input.required ? t.required : t.optional}{') '}</span>)}</dd>
      <dt>{t.contract}</dt><dd>{slot[f.outputContract]}</dd>
      <dt>{t.impact}</dt><dd><strong>{slot[f.impactWarning]}</strong></dd>
      <dt>{t.source}</dt><dd>{slot.sourceRef}</dd>
      <dt>{t.rules}</dt><dd>{slot[f.injectedRulesNote]}</dd>
    </dl>
    <div className="v2-actions">
      {(['baseline', 'active', 'effective'] as const).map(name =>
        <Button key={name} data-view={name} variant={tab === name ? 'primary' : 'secondary'}
          disabled={dirty && name === 'effective'}
          onClick={() => name === 'effective' ? run('preview') : setTab(name)}>{t[name]}</Button>)}
    </div>
    {tab === 'active' ? <>
      <textarea aria-label={t.active} value={text} spellCheck={false} onChange={e => edit(e.target.value, note)} />
      <label>{t.editNote}<input value={note} onChange={e => edit(text, e.target.value)} /></label>
      <div className="v2-actions">
        <Button data-action="save" disabled={!dirty || !text.trim()} onClick={() => run('save')}>{t.savePrompt}</Button>
        {dirty && <Button variant="secondary" onClick={() => edit(slot.activeText, slot.note)}>{t.discard}</Button>}
        <Button variant="secondary" data-action="reset" disabled={!slot.isModified} onClick={() => run('restore')}>
          {t.restore}
        </Button>
      </div>
    </> : <textarea readOnly aria-label={t[tab]} value={tab === 'baseline' ? slot.baselineText : effective} />}
    {dirty && <small>{t.unsaved}</small>}
    <details>
      <summary>{t.samples}</summary>
      {slot.inputs.slice(1).map(input => <label key={input.name}>{input.name}
        <input value={variables[input.name] ?? ''} onChange={e => {
          setVariables({ ...variables, [input.name]: e.target.value });
          setTab('active');
          setResult(undefined);
        }} /></label>)}
      <label>{t.sampleMessage}<input value={message} onChange={e => setMessage(e.target.value)} /></label>
    </details>
    <small>{t.sampleHint}</small>
    <div className="v2-actions">
      <Button data-action="test" disabled={dirty} onClick={() => run('test')}>{t.testPrompt}</Button>
      <Button data-action="history" variant="secondary" disabled={dirty} onClick={() => openLogs(id)}>{t.history}</Button>
    </div>
    {(busy || status) && <p role="status">{busy ? t.loading : status}</p>}
    {result && <section>
      <Button data-action="trace" variant="secondary" onClick={() => openTrace(result.traceId)}>
        {t.logs} · {result.traceId}
      </Button>
      <p>{result.status} {result.httpStatus}</p>
      <pre>{result.preview}</pre>
    </section>}
  </fieldset>;
}
