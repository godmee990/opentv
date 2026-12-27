import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { sectionKeys, validNote, type H3Settings, type H3Treatment, type SectionNotes } from '@shared/h3-sections';
import { sensitiveFraming, storyboardDirections, storySegments } from '@shared/storyboard-plan';
import { suggestionModel } from '@shared/lora';
import { sensitiveWriter } from '@shared/treatment';
import type { BenchInput, BenchResult } from '@shared/director-center';
import { directorBench, directorH3 } from '../api/director-center';
import { ApiError } from '../api/job-poll';
import { directorCopy } from '../i18n/director-center';
import { useAppStore } from '../store/useAppStore';

const useCopy = () => useAppStore(state => directorCopy[state.locale]);

function Treatment({ value, select, dirty }: { dirty?: (id: H3Treatment) => boolean; value: H3Treatment; select: (choice: H3Treatment) => void }) {
  const t = useCopy();
  return <div className="dc-row">{(['normal', 'sensitive'] as const).map(id =>
    <Button key={id} variant="plain" aria-pressed={id === value} data-testid={'treatment-' + id}
      onClick={() => select(id)}>{t[id]}{dirty?.(id) && ' · ' + t.changed}</Button>)}</div>;
}

function Preview({ treatment, notes, result }: { treatment: H3Treatment; notes: SectionNotes; result?: BenchResult['result'] }) {
  const t = useCopy();
  const [audio, setAudio] = useState(true);
  const shots = result?.shots ?? [{ id: 'sample', index: 1, title: t.story, durationSec: 5, scene: t.sample, visualPrompt: '' }];
  return <div className="dc-card dc-output">
    <div className="dc-row"><strong>{result ? t.h3 : t.example}</strong>
      <label><input type="checkbox" checked={audio} onChange={e => setAudio(e.target.checked)} /> {t.audio}</label>
    </div>
    {storySegments(shots).segments.map(part => <pre key={part.start} data-testid="h3-assembled">
      {storyboardDirections(part, [], !audio, '', notes)}{treatment === 'sensitive' && '\n' + sensitiveFraming}
    </pre>)}
  </div>;
}

export function H3Editor({ active }: { active: boolean }) {
  const t = useCopy();
  const [choice, select] = useState<H3Treatment>('normal');
  const [saved, setSaved] = useState<H3Settings>();
  const [draft, setDraft] = useState<H3Settings>();
  const [status, setStatus] = useState<'loading' | 'load' | 'changed' | 'saved' | 'saving' | 'failed' | 'conflict'>('loading');
  const [version, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    directorH3(undefined, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setDraft(value);
      setSaved(value);
      setStatus('saved');
    }, () => { if (!controller.signal.aborted) setStatus('load'); });
    return () => controller.abort();
  }, [version]);
  if (!active) return null;
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const blocked = status === 'load' || status === 'conflict';
  const busy = status === 'saving' || status === 'loading';
  const notes = draft?.profiles[choice] ?? {};
  const valid = draft && Object.values(draft.profiles).every(group => Object.values(group).every(validNote));
  function change(key: keyof SectionNotes, value: string) {
    if (!draft || busy) return;
    const next = { ...notes };
    if (value) next[key] = value;
    else delete next[key];
    setDraft({ ...draft, profiles: { ...draft.profiles, [choice]: next } });
    if (!blocked) setStatus('changed');
  }
  async function save() {
    if (!draft || busy || blocked || !valid) return;
    setStatus('saving');
    try {
      const result = await directorH3(draft);
      setSaved(result);
      setDraft(result);
      setStatus('saved');
    } catch (error) {
      setStatus(error instanceof ApiError && error.status === 409 ? 'conflict' : 'failed');
    }
  }
  return <>
    <div className="dc-row">
      <Treatment value={choice} select={select}
        dirty={id => JSON.stringify(saved?.profiles[id]) !== JSON.stringify(draft?.profiles[id])} />
      <span role={blocked || status === 'failed' ? 'alert' : 'status'}>{t[status === 'changed' && !dirty ? 'saved' : status]}</span>
      {blocked && <Button variant="plain" onClick={() => {
        if (dirty && !window.confirm(t.confirm)) return;
        setStatus('loading');
        reload(v => v + 1);
      }}>{t.reload}</Button>}
      <Button className="dc-save" disabled={busy || blocked || !dirty || !valid} onClick={save} data-testid="h3-save">{t.save}</Button>
    </div>
    <p>{t.sectionHint}</p>
    {draft && <div className="dc-workspace">
      <div className="dc-card dc-sections">
        {sectionKeys.map((key, i) => <div key={key}>
          <div className="dc-row"><label htmlFor={key}>{i + 1} · {t.sections[i]}</label>
            <Button variant="plain" disabled={busy || !notes[key]} onClick={() => change(key, '')}>{t.reset}</Button></div>
          <input id={key} value={notes[key] ?? ''} placeholder={t.sectionExamples[i]} disabled={busy} aria-invalid={!!notes[key] && !validNote(notes[key])}
            onChange={e => change(key, e.target.value)} />
        </div>)}
        {!valid && <p role="alert">{t.noteError}</p>}
      </div>
      <Preview treatment={choice} notes={notes} />
    </div>}
  </>;
}

export function DirectorBench({ active }: { active: boolean }) {
  const t = useCopy();
  const [input, setInput] = useState<BenchInput>({ writer: 'director', treatment: 'normal', story: t.sample, model: suggestionModel });
  const [result, setResult] = useState<BenchResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function change(patch: Partial<BenchInput>) {
    setInput({ ...input, ...patch });
    setResult(undefined);
    setError('');
  }
  async function run(generate: boolean) {
    if (request.current || !input.story.trim()) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const data = await directorBench(generate ? { ...input, signature: result?.signature } : input, generate, controller.signal);
      if (!controller.signal.aborted) setResult(data);
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : '';
      setError(Object.hasOwn(t.errors, code) ? t.errors[code as keyof typeof t.errors] : t.errors.network);
    } finally {
      request.current = null;
      setBusy(false);
    }
  }
  if (!active) return null;
  const invalid = !input.story.trim() || input.story.length > 6000;
  return <div className="dc-workspace">
    <div className="dc-card dc-output">
      <fieldset disabled={busy}>
        <div className="dc-row">
          {(['director', 'script'] as const).map(writer => <Button key={writer} variant="plain" data-testid={'bench-' + writer}
            aria-pressed={input.writer === writer} onClick={() => change({ writer })}>{writer === 'director' ? t.writer : t.scripts}</Button>)}
          <Treatment value={input.treatment} select={treatment => change({ treatment })} />
        </div>
        <label>{t.model}<select value={input.model} onChange={e => change({ model: e.target.value })}>
          {[suggestionModel, sensitiveWriter.model].map(id => <option value={id} key={id}>OpenRouter · {id}</option>)}
        </select></label>
        <label>{t.story}<textarea data-testid="bench-story" value={input.story} onChange={e => change({ story: e.target.value })} /></label>
        <p>{t.fee}</p>
        <span role="status">{input.story.length} / 6000 · {t.review}</span>
        <div className="dc-row">
          <Button variant="plain" data-testid="bench-preview" disabled={invalid} onClick={() => run(false)}>{t.previewMessages}</Button>
          <Button className="dc-save" data-testid="bench-generate" disabled={invalid || !result || !!result.result} onClick={() => run(true)}>{busy ? t.working : t.generate}</Button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {result && <>
        <p>{result.model}</p>
        {result.result && <div data-testid="bench-result">
          <strong>{result.result.title || t.shots} · {result.result.totalDurationSec}s</strong>
          {result.result.shots.map(shot => <details open key={shot.id}><summary>{shot.index} · {shot.title} · {shot.durationSec}s</summary>
            <pre>{[shot.storyEvent, shot.scene, shot.camera, shot.visualPrompt, shot.motionPrompt, shot.dialogue].filter(Boolean).join('\n')}</pre>
          </details>)}
        </div>}
        <strong>system</strong><pre data-testid="bench-system">{result.systemPrompt}</pre>
        <strong>user</strong><pre data-testid="bench-user">{result.prompt}</pre>
      </>}
    </div>
    {result && <Preview treatment={input.treatment} notes={result.sections} result={result.result} />}
  </div>;
}
