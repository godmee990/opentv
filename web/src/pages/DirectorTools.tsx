import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { sectionKeys, sectionRegistry, validTemplate, templatesFor, templateLimit, soundRule, silenceRule,
  type H3Edit, type H3Treatment, type Templates } from '@shared/h3-sections';
import { sensitiveFraming, storyboardDirections, storySegments } from '@shared/storyboard-plan';
import { suggestionModel } from '@shared/lora';
import { sensitiveWriter } from '@shared/treatment';
import type { BenchInput, BenchResult } from '@shared/director-center';
import { directorBench, directorH3 } from '../api/director-center';
import { ApiError } from '../api/job-poll';
import { directorCopy } from '../i18n/director-center';
import { useAppStore } from '../store/useAppStore';
import { H3Versions } from './H3Versions';

const useCopy = () => useAppStore(state => directorCopy[state.locale]);

function Treatment({ value, select, dirty }: { dirty?: (id: H3Treatment) => boolean; value: H3Treatment; select: (choice: H3Treatment) => void }) {
  const t = useCopy();
  return <div className="dc-row">{(['normal', 'sensitive'] as const).map(id =>
    <Button key={id} variant="plain" aria-pressed={id === value} data-testid={'treatment-' + id}
      onClick={() => select(id)}>{t[id]}{dirty?.(id) && ' · ' + t.changed}</Button>)}</div>;
}

function Copy({ text }: { text: string }) {
  const t = useCopy();
  const [state, setState] = useState<'copy' | 'copied' | 'copyError'>('copy');
  useEffect(() => setState('copy'), [text]);
  return <Button variant="plain" onClick={async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('copyError');
    }
  }}>{t[state]}</Button>;
}

function Preview({ treatment, templates, result, source }: {
  treatment: H3Treatment; templates: Templates; result?: BenchResult['result']; source: string;
}) {
  const t = useCopy();
  const [audio, setAudio] = useState(true);
  const shots = result?.shots ?? [{ id: 'sample', index: 1, title: t.story, durationSec: 5, scene: t.sample, visualPrompt: '' }];
  return <div className="dc-card dc-output dc-h3-preview">
    <strong>{result ? t.localShots : t.example}</strong>
    <p>{source} · {t[treatment]} · {audio ? t.withSound : t.silent}</p>
    <label><input type="checkbox" checked={audio} onChange={e => setAudio(e.target.checked)} /> {t.audio}</label>
    <p>{t.attachments}</p>
    {storySegments(shots).segments.map(part => {
      const text = storyboardDirections(part, [], !audio, '', { templates }) + (treatment === 'sensitive' ? '\n' + sensitiveFraming : '');
      return <section key={part.start}>
        <div className="dc-row"><strong>{part.start}s – {part.start + part.durationSec}s</strong><Copy text={text} /></div>
        <pre tabIndex={0} data-testid="h3-assembled">{text}</pre>
      </section>;
    })}
  </div>;
}

const validGroup = (group: Templates) => sectionKeys.every(key => validTemplate(key, group[key]));
let pending: { saved: H3Edit; draft: H3Edit } | undefined;

export function H3Editor({ active, onSaved }: { active: boolean; onSaved: () => void }) {
  const t = useCopy();
  const [choice, select] = useState<H3Treatment>('normal');
  const [saved, setSaved] = useState<H3Edit>();
  const [draft, setDraft] = useState<H3Edit>();
  const [status, setStatus] = useState<'loading' | 'load' | 'saved' | 'saving' | 'failed' | 'conflict'>('loading');
  const [version, reload] = useState(0);
  const dirty = (id: H3Treatment) => sectionKeys.some(key => saved?.templates[id][key] !== draft?.templates[id][key]);
  const changed = dirty('normal') || dirty('sensitive');
  useEffect(() => {
    if (!draft || !saved) return;
    pending = changed ? { saved, draft } : undefined;
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed, draft, saved]);
  useEffect(() => {
    const controller = new AbortController();
    directorH3(undefined, controller.signal).then(({ revision, profiles }) => {
      if (controller.signal.aborted) return;
      const current = { revision, templates: { normal: templatesFor(profiles.normal), sensitive: templatesFor(profiles.sensitive) } };
      const previous = version === 0 && pending ? pending : undefined;
      setDraft(previous?.draft ?? current);
      setSaved(previous?.saved ?? current);
      setStatus(previous && previous.saved.revision !== revision ? 'conflict' : 'saved');
    }, () => { if (!controller.signal.aborted) setStatus('load'); });
    return () => controller.abort();
  }, [version]);
  if (!active) return null;
  const blocked = status === 'load' || status === 'conflict';
  const busy = status === 'saving' || status === 'loading';
  const group = draft?.templates[choice];
  const valid = draft && Object.values(draft.templates).every(validGroup);
  function change(next: Templates) {
    if (!draft || busy) return;
    setDraft({ ...draft, templates: { ...draft.templates, [choice]: next } });
    if (!blocked) setStatus('saved');
  }
  async function save() {
    if (!draft || busy || blocked || !valid) return;
    setStatus('saving');
    try {
      const { revision } = await directorH3(draft);
      const next = { ...draft, revision };
      pending = undefined;
      setSaved(next);
      setDraft(next);
      onSaved();
      setStatus('saved');
    } catch (error) {
      setStatus(error instanceof ApiError && error.status === 409 ? 'conflict' : 'failed');
    }
  }
  return <>
    <div className="dc-row">
      <Treatment value={choice} select={select} dirty={dirty} />
      <span role={blocked || status === 'failed' ? 'alert' : 'status'}>{t[status === 'saved' && changed ? 'changed' : status]} {saved && '· v' + saved.revision}</span>
      <Button variant="plain" disabled={busy} onClick={() => {
        if (changed && !window.confirm(t.confirm)) return;
        setStatus('loading');
        reload(v => v + 1);
      }}>{t.reload}</Button>
      <Button className="dc-save" disabled={busy || blocked || !changed || !valid} onClick={save} data-testid="h3-save">{t.save}</Button>
    </div>
    <p>{t.sectionHint}</p>
    {group && saved && <div className="dc-workspace">
      <div className="dc-card dc-sections">
        <H3Versions key={choice} treatment={choice} draft={group} saved={saved.templates[choice]}
          busy={busy} valid={validGroup(group)} apply={change} />
        {sectionKeys.map((key, i) => {
          const custom = group[key] !== sectionRegistry[key];
          const edited = group[key] !== saved.templates[choice][key];
          const invalid = !validTemplate(key, group[key]);
          return <section key={key}>
            <div className="dc-row"><label htmlFor={key}>{i + 1} · {t.sections[i]}</label>
              <small className="dc-state">{edited ? t.changed : custom ? t.custom : t.builtin}</small>
              <Button variant="plain" disabled={busy || !custom} onClick={() => {
                if (!edited || window.confirm(t.resetOne)) change({ ...group, [key]: sectionRegistry[key] });
              }}>{t.reset}</Button></div>
            <small>{t.sectionHelp[i]} {key === 'overall_soundscape' && soundRule}</small>
            <textarea id={key} value={group[key]} disabled={busy} aria-invalid={invalid}
              onChange={e => change({ ...group, [key]: e.target.value })} />
            {invalid && <span role="alert">{t.noteError} {group[key].length} / {templateLimit}</span>}
            <details><summary>{t.original} · {key}</summary><pre>{sectionRegistry[key]}</pre></details>
          </section>;
        })}
        <div className="dc-row"><Button variant="plain" disabled={busy} data-testid="h3-reset" onClick={() => {
          if (window.confirm(t.replaceConfirm)) change(sectionRegistry);
        }}>{t.resetAll}</Button></div>
        <details><summary>{t.locked}</summary><pre>{[soundRule, silenceRule, choice === 'sensitive' && sensitiveFraming].filter(Boolean).join('\n')}</pre></details>
      </div>
      {validGroup(group) ? <Preview treatment={choice} templates={group} source={dirty(choice) ? t.draft : t.saved + ' v' + saved.revision} />
        : <p role="alert">{t.noteError}</p>}
    </div>}
  </>;
}

export function DirectorBench({ active, version }: { active: boolean; version: number }) {
  const t = useCopy();
  const [input, setInput] = useState<BenchInput>({ writer: 'director', treatment: 'normal', story: t.sample, model: suggestionModel });
  const [result, setResult] = useState<BenchResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setResult(undefined);
    setError('');
    return () => request.current?.abort();
  }, [version]);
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
      if (controller.signal.aborted) return;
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
        <p>{result.model} · {t[input.treatment]} · {t.saved} H3 v{result.revision}</p>
        <details data-testid="bench-templates"><summary>{t.h3} · {t.unresolved}</summary>
          {sectionKeys.map(key => <pre key={key}>{key + '\n' + result.templates[key]}</pre>)}
          {input.treatment === 'sensitive' && <pre>{sensitiveFraming}</pre>}
        </details>
        {result.result && <div data-testid="bench-result">
          <div className="dc-row"><strong>{result.result.title || t.shots} · {result.result.totalDurationSec}s</strong>
            <Copy text={JSON.stringify(result.result, null, 2)} /></div>
          {result.result.shots.map(shot => <details open key={shot.id}><summary>{shot.index} · {shot.title} · {shot.durationSec}s</summary>
            <pre>{[shot.storyEvent, shot.scene, shot.camera, shot.visualPrompt, shot.motionPrompt, shot.dialogue].filter(Boolean).join('\n')}</pre>
          </details>)}
        </div>}
        <div className="dc-row"><strong>system</strong><Copy text={result.systemPrompt} /></div><pre data-testid="bench-system">{result.systemPrompt}</pre>
        <div className="dc-row"><strong>user</strong><Copy text={result.prompt} /></div><pre data-testid="bench-user">{result.prompt}</pre>
      </>}
    </div>
    {result && <Preview treatment={input.treatment} templates={result.templates} source={t.saved + ' v' + result.revision} result={result.result} />}
  </div>;
}
