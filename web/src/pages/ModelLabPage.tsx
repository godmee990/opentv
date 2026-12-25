import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { localPreferences } from '../store/preferences';
import Gear from 'open-design-ui/icons/settings-3-line';
import Chat from 'open-design-ui/icons/chat-3-line';
import Copy from 'open-design-ui/icons/file-copy-line';
import Check from 'open-design-ui/icons/check-line';
import Send from 'open-design-ui/icons/arrow-up-line';
import Stop from 'open-design-ui/icons/stop-fill';
import Down from 'open-design-ui/icons/arrow-down-s-line';
import Close from 'open-design-ui/icons/close-line';
import Add from 'open-design-ui/icons/add-line';
import type { LabCatalog, LabEffort, LabError, LabMessage, LabTurn as Turn } from '@shared/model-lab';
import { ModelLabHistory } from './ModelLabHistory';
import { modelLab } from '../api/client';
import { SimpleMarkdown } from '../components/agent/SimpleMarkdown';
import { useI18n } from '../store/useI18n';
import { ModelLabSettings, readPreferences, storageKey } from './ModelLabSettings';
import './model-lab.css';

type RequestState = { status: 'idle' } | { status: 'streaming'; turn: Turn } | { status: 'failed'; error: LabError };

function Reply({ turn, pending }: { turn: Turn; pending?: boolean }) {
  const t = useI18n().modelLab;
  const [copy, setCopy] = useState<'copy' | 'copied' | 'copyFailed'>('copy');
  return <article>
    <div className="lab-user">{turn.question}</div>
    <div className="lab-author">{turn.model}{turn.effort && <small> · {t.reasoning} {t.effort[turn.effort]}</small>}</div>
    {turn.answer ? <SimpleMarkdown text={turn.answer} textOnly /> : <span>…</span>}
    {!pending && <Button variant="plain" className="lab-copy" onClick={async () => {
      try {
        await navigator.clipboard.writeText(turn.answer);
        setCopy('copied');
      } catch {
        setCopy('copyFailed');
      }
    }}>{copy === 'copied' ? <Check /> : <Copy />}{t[copy]}</Button>}
  </article>;
}

export default function ModelLabPage() {
  const t = useI18n().modelLab;
  const [prefs, setPrefs] = useState(readPreferences);
  const { settings, modelId } = prefs;
  const [storageError, setStorageError] = useState(false);
  const [messages, setMessages] = useState<Turn[]>([]);
  const [sessionId, setSessionId] = useState<string>(() => crypto.randomUUID());
  const [showHistory, setShowHistory] = useState(() => window.innerWidth >= 1000);
  const [unsaved, setUnsaved] = useState(false);
  const [draft, setDraft] = useState('');
  const [request, setRequest] = useState<RequestState>({ status: 'idle' });
  const [catalog, setCatalog] = useState<LabCatalog | null>();
  const [refresh, setRefresh] = useState(0);
  const [panel, setPanel] = useState<'settings' | 'choose'>();
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const active = useRef<AbortController | null>(null);
  const busy = request.status === 'streaming';
  const selected = catalog?.models.find(m => m.id === modelId);
  const efforts = selected?.efforts;
  const effort = efforts?.find(level => level === prefs.efforts?.[modelId]) ?? efforts?.[0];
  const filtered = panel === 'choose' && catalog?.models.filter(m =>
    (m.id + ' ' + m.name).toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    try {
      localPreferences().set(storageKey, JSON.stringify(prefs));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [prefs]);

  useEffect(() => {
    const controller = new AbortController();
    setCatalog(undefined);
    modelLab.models(controller.signal).then(data => {
      if (!controller.signal.aborted) setCatalog(data);
    }).catch(() => {
      if (!controller.signal.aborted) setCatalog(null);
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    composer.current?.focus();
    return () => active.current?.abort();
  }, []);

  useEffect(() => {
    if (panel) dialog.current?.showModal();
    else dialog.current?.close();
  }, [panel]);

  useEffect(() => {
    if (pinned.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, request]);

  async function send() {
    if (active.current || !draft.trim() || !selected || !catalog?.configured) return;
    const controller = new AbortController();
    active.current = controller;
    const question = draft;
    let answer = '';
    const turn = { question, model: modelId, answer, effort };
    const history: LabMessage[] = messages.flatMap(m => [
      { role: 'user', content: m.question }, { role: 'assistant', content: m.answer },
    ]);
    history.push({ role: 'user', content: question });
    pinned.current = true;
    setDraft('');
    setRequest({ status: 'streaming', turn });
    try {
      const error = await modelLab.chat({ ...settings, sessionId, effort, model: modelId, messages: history }, controller.signal, delta => {
        answer += delta;
        if (!controller.signal.aborted) setRequest({ status: 'streaming', turn: { ...turn, answer } });
      });
      if (controller.signal.aborted) return;
      if (error && error !== 'unsaved') {
        setDraft(question);
        setRequest({ status: 'failed', error });
      } else {
        setUnsaved(error === 'unsaved');
        setMessages([...messages, { ...turn, answer }]);
        setRequest({ status: 'idle' });
      }
    } catch {
      if (!controller.signal.aborted) {
        setDraft(question);
        setRequest({ status: 'failed', error: 'network' });
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        composer.current?.focus();
      }
    }
  }

  function clear(fresh: boolean) {
    active.current?.abort();
    active.current = null;
    if (fresh) {
      setMessages([]);
      setSessionId(crypto.randomUUID());
      setUnsaved(false);
      pinned.current = true;
    }
    setDraft(!fresh && busy ? request.turn.question : '');
    setRequest({ status: 'idle' });
    composer.current?.focus();
  }

  const warning = catalog === null ? t.errors.network : catalog && !catalog.configured ? t.errors.configure
    : catalog && modelId && !selected ? t.errors.unavailable : '';
  return <section className="lab" data-testid="model-lab">
    <header className="lab-row">
      <h1>{t.title}</h1>
      <Button variant="plain" onClick={() => clear(true)}><Add />{t.fresh}</Button>
      <Button variant="plain" aria-pressed={showHistory} className="lab-toggle" onClick={() => setShowHistory(!showHistory)}>
        <Chat />{t.history}
      </Button>
      <Button variant="plain" onClick={() => setPanel('settings')}><Gear />{t.settings}</Button>
    </header>
    {showHistory && <ModelLabHistory id={sessionId} revision={messages.length} busy={busy} close={() => setShowHistory(false)}
      removed={() => clear(true)} select={(key, turns) => {
        if (active.current) return;
        setMessages(turns);
        setSessionId(key);
        setPrefs(p => ({ ...p, modelId: turns[turns.length - 1].model }));
        setDraft('');
        setUnsaved(false);
        setRequest({ status: 'idle' });
        pinned.current = true;
        if (window.innerWidth < 1000) setShowHistory(false);
        composer.current?.focus();
      }} />}
    <div className="lab-log" ref={log} role="log" onScroll={e => {
      const el = e.currentTarget;
      pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60;
    }}>
      {!messages.length && !busy && <div className="lab-welcome"><Chat size={32} /><h2>{t.welcome}</h2>{t.hint}</div>}
      {messages.map((turn, i) => <Reply key={sessionId + i} turn={turn} />)}
      {busy && <Reply turn={request.turn} pending />}
    </div>
    <footer>
      {storageError && <p role="alert">{t.storage}</p>}
      {unsaved && <p role="alert">{t.unsaved}</p>}
      {warning && <div className="lab-row" role="alert">{warning}<Button variant="plain" onClick={() => setRefresh(refresh + 1)}>{t.refresh}</Button></div>}
      {request.status === 'failed' && <div className="lab-row" role="alert">{t.errors[request.error]}
        <Button variant="plain" disabled={!selected || !draft.trim() || !catalog?.configured} onClick={send}>{t.retry}</Button>
      </div>}
      <div className="lab-compose">
        <textarea ref={composer} rows={2} aria-label={t.draft} placeholder={t.draft} value={draft} readOnly={busy}
          onChange={e => { setDraft(e.target.value); if (!busy) setRequest({ status: 'idle' }); }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              if (!e.repeat) void send();
            }
          }} />
        <div className="lab-row">
          <Button variant="plain" className="lab-switch" aria-label={t.choose} title={modelId} disabled={busy}
            onClick={() => { setQuery(''); setPanel('choose'); }}>
            <span>{selected?.name || modelId || t.choose}</span><Down />
          </Button>
          {efforts && <label className="lab-effort">{t.reasoning}
            <select aria-label={t.reasoning} disabled={busy || efforts.length === 1} value={effort}
              onChange={e => setPrefs({ ...prefs, efforts: { ...prefs.efforts, [modelId]: e.target.value as LabEffort } })}>
              {efforts.map(level => <option key={level} value={level}>{efforts.length === 1 ? t.fixed : t.effort[level]}</option>)}
            </select>
          </label>}
          <Button variant="plain" className="lab-primary" aria-label={busy ? t.stop : t.send}
            disabled={!busy && (!draft.trim() || !selected || !catalog?.configured)}
            onClick={() => busy ? clear(false) : void send()}>{busy ? <Stop /> : <Send />}</Button>
        </div>
      </div>
    </footer>
    <dialog ref={dialog} aria-labelledby="lab-title" onCancel={() => setPanel(undefined)}
      onClick={e => { if (e.target === e.currentTarget) setPanel(undefined); }}>
      {panel && <div className="lab-panel">
        <div className="lab-row">
          <h2 id="lab-title">{t[panel]}</h2>
          {panel === 'choose' && <Button variant="plain" disabled={catalog === undefined} onClick={() => setRefresh(refresh + 1)}>{t.refresh}</Button>}
          <Button variant="plain" aria-label={t.close} onClick={() => setPanel(undefined)}><Close /></Button>
        </div>
        {panel === 'settings' ? <ModelLabSettings value={prefs} save={presets => setPrefs({ ...prefs, presets })}
          apply={next => { setPrefs({ ...prefs, settings: next }); setPanel(undefined); }} /> : <>
          <input autoFocus type="search" placeholder={t.search} aria-label={t.search} value={query} onChange={e => setQuery(e.target.value)} />
          {catalog === undefined ? t.loading : !catalog ? t.errors.network : !catalog.models.length ? t.noModels
            : !filtered || !filtered.length ? t.noMatch : <div className="lab-models">
              {filtered.map(m => <Button variant="plain" key={m.id} aria-pressed={m.id === modelId} onClick={() => {
                setPrefs({ ...prefs, modelId: m.id });
                setPanel(undefined);
                composer.current?.focus();
              }}>
                <span>{m.name}<small>{m.id}</small></span>
                <small>{m.context && Math.round(m.context / 1024) + 'K'}
                  {m.free ? <strong>{t.free}</strong> : m.prices && <span title={t.price}>$ {m.prices.map(n => +n.toPrecision(4)).join(' / ')}</span>}
                </small>
                {m.id === modelId && <Check />}
              </Button>)}
            </div>}
        </>}
      </div>}
    </dialog>
  </section>;
}
