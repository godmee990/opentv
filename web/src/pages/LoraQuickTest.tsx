import { LoraShotSuggestion } from './LoraShotSuggestion';
import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState } from 'react';
import { h3Binding } from '@shared/h3-routing';
import { leadRoles, loraPrompt, slotFor, testPrompt, validTestPrompt, type LeadRole, type LoraEntry, type LoraTestTarget } from '@shared/lora';
import type { AssetRef } from '@shared/types';
import { api } from '../api/client';
import { ApiError } from '../api/job-poll';
import { checkRef2va, loadLead, saveLead, prepareLoraTest } from '../api/lora';
import { useAppStore } from '../store/useAppStore';
import { useLoraCopy } from './useLoraCopy';

type State = { phase: 'draft' | 'reviewing' | 'submitting' | 'running' }
  | { phase: 'review'; target: LoraTestTarget; signature: string; host: string; prompt: string }
  | { phase: 'error'; target?: LoraTestTarget; message?: string }
  | { phase: 'complete'; project: string; asset: AssetRef };

function LeadImage({ image, role, change }: { image?: File; role: LeadRole; change: (file?: File) => void }) {
  const t = useLoraCopy();
  const [url, preview] = useState('');
  useEffect(() => {
    if (!image) return;
    const src = URL.createObjectURL(image);
    preview(src);
    return () => URL.revokeObjectURL(src);
  }, [image]);
  return <>
    <label className="lr-upload">{image ? t.test.replace : t.test.upload}
      <input type="file" name={role} accept="image/png,image/jpeg,image/webp" onChange={event => {
        const file = event.target.files?.[0];
        if (file) change(file);
        event.target.value = '';
      }} />
    </label>
    {image && <>
      <img alt={image.name} src={url} />
      <small>{image.name}</small>
      <Button variant="plain" onClick={() => change()}>{t.remove}</Button>
    </>}
  </>;
}

export function LoraQuickTest({ file, example, insertTriggers, strength, refresh, close }: {
  file: LoraEntry; example: string; insertTriggers: boolean; strength: number; refresh: () => Promise<boolean>; close: (rate?: boolean) => void;
}) {
  const t = useLoraCopy();
  const q = t.test;
  const scope = useAppStore(s => s.accountStatus?.accountScope);
  const [slot] = useState(() => slotFor(file));
  const [state, set] = useState<State>({ phase: 'draft' });
  const [images, attach] = useState<Partial<Record<LeadRole, File>>>({});
  const [sync, setSync] = useState<'loading' | 'ready' | 'saving' | 'failed' | 'unsaved'>('loading');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setSync('loading');
    Promise.all(leadRoles.map(role => loadLead(role, controller.signal))).then(([male, female]) => {
      if (controller.signal.aborted) return;
      attach({ male, female });
      setSync('ready');
    }).catch(() => {
      if (!controller.signal.aborted) setSync('failed');
    });
    return () => controller.abort();
  }, [attempt]);
  async function changeLead(role: LeadRole, file?: File) {
    setSync('saving');
    try {
      await saveLead(role, file);
      if (!file) edit(previous => previous.replaceAll('@[' + role + ']', ''));
      attach(previous => ({ ...previous, [role]: file }));
      setSync('ready');
    } catch {
      setSync('unsaved');
    }
  }
  const [prompt, edit] = useState(example);
  const [weight, adjust] = useState(String(strength));
  const [seed, reseed] = useState(() => String(crypto.getRandomValues(new Uint32Array(1))[0]));
  const [insert, toggle] = useState(insertTriggers);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const lock = useRef(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const roles = leadRoles.filter(role => images[role]);
  const tag = (role: LeadRole) => '<Picture ' + (roles.indexOf(role) + 1) + '>';
  const resolved = testPrompt(prompt, roles);
  const preview = loraPrompt(resolved, [{ ...slot, insert }]);
  const valid = sync === 'ready' && roles.every(role => images[role]!.size <= 20 * 1024 * 1024) && validTestPrompt(preview, roles.length) && weight !== '' && Math.abs(Number(weight)) <= 2 &&
    seed !== '' && Number.isSafeInteger(Number(seed)) && Number(seed) >= 0;
  const busy = sync === 'saving' || state.phase === 'reviewing' || state.phase === 'submitting' || state.phase === 'running';
  function mention(role: LeadRole) {
    const area = input.current!;
    const token = '@[' + role + ']';
    const start = area.selectionStart;
    edit(prompt.slice(0, start) + token + prompt.slice(area.selectionEnd));
    area.focus();
    requestAnimationFrame(() => area.setSelectionRange(start + token.length, start + token.length));
  }
  async function review() {
    if (lock.current || !valid) return;
    lock.current = true;
    set({ phase: 'reviewing' });
    let target = state.phase === 'error' ? state.target : undefined;
    try {
      if (target) {
        const canvas = await api.getCanvas(target.project, target.canvas);
        const nodeId = target.node;
        const node = canvas.nodes.find(n => n.id === nodeId);
        const asset = node?.data.outputAssets?.[0];
        if (asset) {
          set({ phase: 'complete', project: target.project, asset });
          await refresh();
          return;
        }
        throw Error('No confirmed result');
      } else {
        if (roles.length) {
          const status = await checkRef2va();
          if (status !== 'ready') {
            set({ phase: 'error', message: t.ref2va[status] });
            return;
          }
        }
        const form = new FormData();
        for (const [key, value] of Object.entries({ id: slot.id, revision: slot.revision, installed: slot.name,
          prompt, seed, strength: weight, insert })) form.set(key, String(value));
        for (const role of roles) form.set(role, images[role]!);
        target = await prepareLoraTest(form);
      }
      const { rows, signature } = await api.reviewRun(target.project, target.canvas, { nodeIds: [target.node] }, target.revision);
      const [row] = rows;
      const refs = row?.references;
      if (rows.length !== 1 || row.id !== target.node || row.state !== 'confirm' || !refs || refs.images !== roles.length ||
          refs.protocol !== (roles.length ? 'h3-companion' : 'h3-fl2va') || (roles.length && (!row.h3 || row.h3.pending ||
          row.h3.loras[0]?.name !== slot.name || row.h3.loras[0].strength !== Number(weight) ||
          row.h3.inputs.length !== roles.length || row.h3.inputs.some((item, i) => item.role !== 'character' || item.tag !== tag(roles[i]))))) {
        throw Error('Invalid H3 review');
      }
      set({ phase: 'review', target, signature, host: refs.host, prompt: row.h3?.prompt ?? preview });
    } catch (error) {
      const body = error instanceof ApiError ? error.body : undefined;
      const code = body && typeof body === 'object' && 'reason' in body ? body.reason : undefined;
      const message = code === 'h3_ref2va_config' ? t.ref2va.configure
        : typeof code === 'string' && code.startsWith('video_ref_') ? q.references : q.error;
      set({ phase: 'error', message, target: state.phase === 'error' ? state.target : undefined });
    } finally {
      lock.current = false;
    }
  }
  async function generate() {
    if (state.phase !== 'review' || lock.current) return;
    lock.current = true;
    const { target, signature } = state;
    set({ phase: 'submitting' });
    try {
      const { project, canvas, node, revision } = target;
      const result = await api.runNode(project, canvas, node, { idempotencyKey: project }, revision, scope,
        { [node]: { durationSec: 3, resolution: '480p' } }, { signature, selections: {} }, undefined, () => set({ phase: 'running' }));
      const asset = result.canvas?.nodes.find(n => n.id === node)?.data.outputAssets?.[0];
      if (!asset) throw Error('Missing result');
      set({ phase: 'complete', project, asset });
      await refresh();
    } catch {
      set({ phase: 'error', target });
    } finally {
      lock.current = false;
    }
  }
  const editing = state.phase === 'draft' || (state.phase === 'error' && !state.target);
  return <dialog ref={dialog} className="lora lr-modal lr-test" aria-label={q.open}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="lr-row"><h2>{q.open}</h2><Button variant="plain" disabled={busy} onClick={() => close()}>{t.close}</Button></header>
    <strong>{h3Binding({ hasReferenceImages: !!roles.length }).model} · {q.settings}</strong>
    <p>{slot.name} × {weight} · Turbo × 1.0 · {t.seed} {seed}</p>
    {editing && <>
      <small>{q.hint}</small>
      <small>{q.shared}</small>
      {sync === 'loading' && <small role="status">{q.loading}</small>}
      {sync === 'failed' && <p role="alert">{q.loadError} <Button variant="plain" onClick={() => retry(attempt + 1)}>{q.retry}</Button></p>}
      {sync === 'unsaved' && <p role="alert">{q.saveError} <Button variant="plain" onClick={() => retry(attempt + 1)}>{q.retry}</Button></p>}
      {sync === 'saving' && <small role="status">{q.saving}</small>}
      {sync !== 'loading' && sync !== 'failed' && <fieldset disabled={sync === 'saving'} className="lr-pair">{leadRoles.map(role => <div className="lr-card" key={role}>
        <strong>{q[role]} {images[role] && tag(role)}</strong>
        <LeadImage role={role} image={images[role]} change={image => void changeLead(role, image)} />
        {images[role] && <Button variant="plain" data-role={role} onClick={() => mention(role)}>{q.add}</Button>}
      </div>)}</fieldset>}
      <LoraShotSuggestion prompt={prompt} edit={edit} />
      <textarea id="lr-quick-prompt" ref={input} rows={3} value={prompt} onChange={e => edit(e.target.value)} />
      <div className="lr-row">
        <label>{t.weight} <input type="number" min="-2" max="2" step="any" value={weight} onChange={e => adjust(e.target.value)} /></label>
        <label>{t.seed} <input type="number" min="0" value={seed} onChange={e => reseed(e.target.value)} /></label>
        <label><input type="checkbox" checked={insert} onChange={() => toggle(!insert)} /> {t.insert} · {slot.triggers.join(', ')}</label>
      </div>
      <strong>{t.preview}</strong>
      <pre>{preview}</pre>
    </>}
    {!roles.length && <small>{q.text}</small>}
    {state.phase === 'review' && <>
      <p>{q.cost}</p><strong>{state.host}</strong>
      {roles.map(role => <div key={role}>{tag(role)} · {q[role]} · {images[role]?.name}</div>)}
      <pre>{state.prompt}</pre>
    </>}
    {busy && sync !== 'saving' && <div role="status"><progress /> {state.phase === 'running' ? q.running : state.phase === 'reviewing' ? q.reviewing : q.submitting}</div>}
    {state.phase === 'complete' && <>
      <h3>{q.complete}</h3><video controls src={api.getAssetFileUrl(state.project, state.asset)} />
      <Button variant="plain" onClick={() => close(true)}>{q.rate}</Button>
    </>}
    {((sync === 'ready' && !valid) || state.phase === 'error') && <p role="alert">{state.phase === 'error' ? state.target ? q.uncertain : state.message : q.error}</p>}
    <div className="lr-row">
      {(state.phase === 'review' || (state.phase === 'error' && state.target)) &&
        <Button variant="plain" onClick={() => set({ phase: 'draft' })}>{q.edit}</Button>}
      {state.phase === 'review' && <Button variant="plain" className="primary" onClick={generate}>{q.generate}</Button>}
      {(editing || state.phase === 'error') && <Button variant="plain" className="primary" disabled={!valid} onClick={review}>
        {state.phase === 'error' ? q.retry : q.review}</Button>}
    </div>
  </dialog>;
}
