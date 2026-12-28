import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { Lora, Parameters, Render } from '@shared/v2/lab';
import { lab } from '../api/lab';
import { useI18n } from '../store/useI18n';

export function LabCard({ item, shot, patch, update, saveTriggers, fail, openTrace }: {
  item: Lora; shot: Render; patch: (value: Partial<Render>) => void; update: (item: Lora) => void;
  saveTriggers: (words: string) => void;
  fail: (error: Error) => void; openTrace: (id: string) => void;
}) {
  const t = useI18n().v2;
  const copy = t.lab;
  const [index, setIndex] = useState(0);
  const [trace, setTrace] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const examples = item.examples ?? [];
  const example = examples[index];
  const params = item.recommendedParams ?? { strength: item.defaultStrength };
  const fields = ['strength', 'width', 'height', 'durationSec', 'steps', 'cfg'] as const;
  const label = (key: typeof fields[number]) => key === 'strength' ? t.loraStrength : key === 'cfg' ? 'CFG' : t[key];
  function readParams(form: HTMLFormElement) {
    const data = new FormData(form);
    const values: Parameters = { samplePrompt: String(data.get('samplePrompt')) };
    for (const key of fields) if (data.get(key + 'Param')) values[key] = Number(data.get(key + 'Param'));
    return values;
  }
  function apply(values: Parameters, seed?: number) {
    const dimensions = (n: number) => Math.min(2048, Math.max(256, Math.round(n / 32) * 32));
    patch({ userDraft: values.samplePrompt || shot.userDraft || item.displayName, loraStrength: values.strength ?? shot.loraStrength,
      width: dimensions(values.width ?? shot.width), height: dimensions(values.height ?? shot.height),
      durationSec: values.durationSec ?? shot.durationSec, steps: values.steps ?? shot.steps, cfg: values.cfg ?? shot.cfg,
      seed: seed ?? shot.seed });
  }
  return <div className="lab-card">
    <form className="v2-fields lab-triggers" key={item.triggerWords} onSubmit={event => {
      event.preventDefault();
      saveTriggers(String(new FormData(event.currentTarget).get('triggerWords')).trim());
    }}>
      <label>{copy.triggerWords}<input name="triggerWords" defaultValue={item.triggerWords} /></label>
      <Button type="submit" variant="secondary">{copy.save}</Button>
    </form>
    <div className="v2-actions">
      {item.triggerWords.split(/[,，]/).map(word => word.trim()).filter(Boolean).map((word, i) =>
        <Button variant="secondary" key={i} onClick={() => patch({ userDraft: [shot.userDraft, word].filter(Boolean).join(', ') })}>{word}</Button>)}
      <Button disabled={!item.triggerWords} onClick={() => navigator.clipboard.writeText(item.triggerWords).catch(fail)}>{copy.copy}</Button>
      <Button disabled={!item.triggerWords} onClick={() => patch({ userDraft: [shot.userDraft, item.triggerWords].filter(Boolean).join(', ') })}>
        {copy.insert}</Button>
    </div>
    <strong>{copy.guide}</strong>
    <p>{item.usageGuide || item.notes || '—'}</p>
    <div className="v2-actions">
      <Button variant="ghost" disabled={busy} onClick={() => {
        setBusy(true);
        lab.profile(item.id).then(result => {
          setTrace(result.traceId);
          if (result.status === 'ok') update(result.item);
          else fail(new Error(t.fail));
        }).catch(fail).finally(() => setBusy(false));
      }}>{busy ? t.loading : copy.profile}</Button>
      {trace && <Button onClick={() => openTrace(trace)}>{t.logs} · {trace}</Button>}
    </div>
    <form key={item.updatedAt} onSubmit={event => {
      event.preventDefault();
      const recommendedParams = readParams(event.currentTarget);
      lab.save({ id: item.id, recommendedParams }).then(update).catch(fail);
    }}>
      <strong>{copy.params}</strong>
      <div className="v2-fields v2-numbers">
        {fields.map(key => <label key={key}>{label(key)}<input name={key + 'Param'} type="number"
          step="any" defaultValue={params[key]} /></label>)}
      </div>
      <label>{copy.samplePrompt}<textarea name="samplePrompt" defaultValue={params.samplePrompt} /></label>
      <div className="v2-actions">
        <Button type="submit" variant="secondary">{copy.save}</Button>
        <Button type="button" onClick={event => apply(readParams(event.currentTarget.form!))}>{copy.apply}</Button>
      </div>
    </form>
    {example && <>
      <div className="v2-actions"><strong>{copy.examples} · {examples.length}</strong>
        <Button variant="secondary" onClick={() => setShow(!show)}>{copy.loadMedia}</Button></div>
      {show && <div className="lab-gallery">{examples.map((entry, i) =>
        <Button variant="ghost" key={entry.id} type="button" aria-pressed={i === index} onClick={() => setIndex(i)}>
          {(entry.localPath || entry.url.startsWith('https://')) && (entry.mediaKind === 'video'
            ? <video muted preload="metadata" src={entry.localPath ? lab.example(item.id, entry.id) : entry.url} controls={i === index} />
            : <img loading="lazy" referrerPolicy="no-referrer" src={entry.url} alt={item.displayName} />)}
          {i + 1}
        </Button>)}</div>}
      <small>{fields.map(key => label(key) + ' ' + (example[key] ?? params[key] ?? '—')).join(' · ')} · {t.seed} {example.seed ?? '—'}</small>
      <p>{example.prompt || params.samplePrompt || item.displayName} {example.negativePrompt} {example.notes}</p>
      <Button onClick={() => apply({ ...params, ...example, samplePrompt: example.prompt || params.samplePrompt || item.displayName }, example.seed)}>
        {copy.applyExample}</Button>
    </>}
  </div>;
}
