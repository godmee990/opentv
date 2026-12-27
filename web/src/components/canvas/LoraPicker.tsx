import { useStoryboardPreview } from './useStoryboardPreview';
import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState } from 'react';
import { activeStack, flFrameCount, loraPrompt, slotFor, type LoraCatalog, type LoraSlot } from '@shared/lora';
import { h3Opening, h3Role } from '@shared/h3-opening';
import { storyboardPlan, sensitiveFraming } from '@shared/storyboard-plan';
import type { CanvasNode } from '@shared/types';
import { api } from '../../api/client';
import { loraLibrary, matchesLora } from '../../api/lora';
import { useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';
import { exampleFor, LoraExample } from '../../pages/LoraExample';
import '../../pages/lora.css';

export default function LoraPicker({ node }: { node: CanvasNode }) {
  const t = useI18n().lora;
  const [editingRoles, setEditingRoles] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [library, setLibrary] = useState<LoraCatalog>();
  const [error, setError] = useState('');
  const [query, search] = useState('');
  const [name, rename] = useState('');
  const [approve, confirm] = useState(false);
  const canvas = useAppStore(s => s.getActiveCanvas());
  const update = useAppStore(s => s.updateNode);
  const run = useAppStore(s => s.runNode);
  const choose = useAppStore(s => s.selectNodeTake);
  const project = useAppStore(s => s.activeProjectId);
  const data = node.data;
  const slots = data.loras ?? [];
  const plan = storyboardPlan(canvas, node);
  const seconds = plan?.durationSec ?? data.durationSec ?? 5;
  const reference = data.model === 'local/minimax-h3-ref2va' && data.mode === 'reference-to-video';
  const frames = data.model === 'local/minimax-h3-fl2va' && flFrameCount(data.mode) >= 0;
  const supported = data.providerId === 'local-minimax-h3' && (reference || frames) &&
    (data.batchCount ?? 1) === 1 && (!plan || plan.segments.length === 1);
  const manual = data.videoTreatment === 'normal' || data.videoTreatment === 'sensitive';
  const files = library?.files.filter(f => f.available && f.compatible && f.installed) ?? [];
  const matches = files.filter(f => matchesLora(f, query));
  const history = data.takeHistory ?? [];
  const pair = history.findLast(take => take.lora?.comparison)?.lora?.comparison?.id;
  const takes = pair ? (['A', 'B'] as const).map(arm => history.findLastIndex(take =>
    take.lora?.comparison?.id === pair && take.lora.comparison.arm === arm)) : [];
  const videos = useRef<Array<HTMLVideoElement | null>>([]);
  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    let current = true;
    loraLibrary().then(value => { if (current) setLibrary(value); }, () => { if (current) setError(t.error); });
    return () => { current = false; };
  }, [open, t.error]);
  function save(loras: LoraSlot[]) {
    try {
      activeStack(loras);
      setError('');
      confirm(false);
      update(node.id, { loras, ...(loras.length && data.seed === undefined ? { seed: crypto.getRandomValues(new Uint32Array(1))[0] } : {}) });
    } catch {
      setError(t.stale);
    }
  }
  function move(i: number, by: number) {
    const next = slots.slice();
    next.splice(i + by, 0, ...next.splice(i, 1));
    save(next);
  }
  const active = slots.filter(s => s.enabled);
  const stale = active.some(s => !files.some(f => f.id === s.id && f.revision === s.revision && f.sha256 === s.sha256 && (f.installed === s.name || f.legacyName === s.name)));
  const story = useStoryboardPreview(node, plan, open);
  const base = (h3Opening(canvas, node)?.prefix ?? '') + (data.prompt?.trim() ?? '');
  const preview = plan ? story : loraPrompt(base, active) + (data.videoTreatment === 'sensitive' ? '\n' + sensitiveFraming : '');
  const images = reference && !plan && canvas ? [
    ...canvas.nodes.flatMap(source => {
      if (!canvas.edges.some(e => e.source === source.id && e.target === node.id)) return [];
      const asset = source.data.outputAssets?.[0] ?? source.data.inputAssets?.[0];
      return asset?.kind === 'image' ? [{ key: 'node:' + source.id, name: source.data.label || asset.name,
        role: h3Role(node, asset, source) }] : [];
    }),
    ...(data.inputAssets ?? []).filter(a => a.kind === 'image').map(a => ({
      key: 'asset:' + a.id, name: a.name, role: h3Role(node, a),
    })),
  ] : [];
  const compared = history[takes[0]]?.lora;
  const close = () => { dialog.current?.close(); setOpen(false); confirm(false); };
  return <>
    <Button variant="plain" type="button" className="otv-dock-add-ref-btn" data-testid="lora-picker" onClick={() => setOpen(true)}>
      LoRA · {active.length}
    </Button>
    {!!images.length && <>
      <Button variant="plain" type="button" className="otv-dock-add-ref-btn" data-testid="h3-roles"
        onClick={() => setEditingRoles(true)}>{t.h3.roles}</Button>
      {editingRoles && <dialog ref={el => { el?.showModal(); }} onClose={() => setEditingRoles(false)} className="lora lr-modal nowheel nodrag" aria-label={t.h3.roles} onKeyDown={e => e.stopPropagation()}>
        <header className="lr-row"><h2>{t.h3.roles}</h2>
          <Button variant="plain" onClick={() => setEditingRoles(false)}>{t.close}</Button></header>
        <p>{t.h3.hint}</p>
        {images.map(({ key, name, role }) => <label key={key} className="lr-row">
          <span style={{ overflowWrap: 'anywhere' }}>{name}</span>
          <select data-testid={'h3-role-' + key} value={role} onChange={event => {
            const value = event.target.value;
            if (value === 'character' || value === 'scene' || value === 'motion' || value === 'reference') {
              update(node.id, { h3ReferenceRoles: { ...data.h3ReferenceRoles, [key]: value } });
            }
          }}>
            {(['reference', 'character', 'scene', 'motion'] as const).map(r => <option key={r} value={r}>{t.h3[r]}</option>)}
          </select>
        </label>)}
        <Button variant="plain" onClick={() => update(node.id, { h3ReferenceRoles: {} })}>{t.h3.reset}</Button>
      </dialog>}
    </>}
    {open && <dialog ref={dialog} className="lora lr-modal" onClose={close} onKeyDown={e => e.stopPropagation()}>
      <header className="lr-row"><h2>{t.title}</h2><Button variant="plain" onClick={close}>{t.close}</Button></header>
      <p>Turbo · 1.0 · {t.locked}</p>
      <div className="lr-row">
        <input type="search" value={query} placeholder={t.search} onChange={e => search(e.target.value)} />
        <select aria-label={t.choose} value="" onChange={e => {
          const file = files.find(f => f.id === e.target.value);
          if (file) save([...slots, slotFor(file)]);
        }}>
          <option value="">{t.choose}</option>
          {matches.map(f =>
            <option key={f.id} value={f.id}>{f.personal?.name || f.title} · {f.path}</option>)}
        </select>
      </div>
      {query.trim() && <small role="status">{matches.length} / {files.length} · {t.installed}
        {matches.slice(0, 3).map(f => ' · ' + (f.personal?.name || f.title || f.path))}
        {matches.length > 3 && ' …'}
      </small>}
      {slots.map((s, i) => {
        const file = library?.files.find(f => f.id === s.id);
        const patch = (values: Partial<LoraSlot>) => save(slots.map((item, j) => i === j ? { ...item, ...values } : item));
        return <div className="lr-card" key={s.id + i}>
          <strong>{file?.personal?.name || file?.title || s.name} · {file?.path}</strong>
          <LoraExample text={file ? exampleFor(file) : [...s.triggers, s.name].join(', ')} fallback={!file?.personal?.example.trim()} preview />
          <div className="lr-row">
            <label><input type="checkbox" checked={s.enabled} onChange={() => patch({ enabled: !s.enabled })} /> {t.enabled}</label>
            <label>{t.weight} <input type="number" min="-2" max="2" step="0.05" value={s.strength}
              onChange={e => patch({ strength: e.target.valueAsNumber })} /></label>
            <label><input type="checkbox" checked={s.insert} onChange={() => patch({ insert: !s.insert })} /> {t.insert} · {s.triggers.join(', ')}</label>
            <Button variant="plain" disabled={!i} onClick={() => move(i, -1)}>{t.up}</Button>
            <Button variant="plain" disabled={i === slots.length - 1} onClick={() => move(i, 1)}>{t.down}</Button>
            <Button variant="plain" onClick={() => save(slots.filter((_, j) => j !== i))}>{t.remove}</Button>
          </div>
        </div>;
      })}
      <div className="lr-row">
        <input placeholder={t.combo} value={name} onChange={e => rename(e.target.value)} />
        <Button variant="plain" disabled={!name.trim() || !active.length || stale} onClick={async () => {
          try { setLibrary(await loraLibrary('combo', { name, stack: slots })); rename(''); }
          catch { setError(t.error); }
        }}>{t.saveCombo}</Button>
        <select value="" aria-label={t.reuse} onChange={e => {
          const combo = library?.combos.find(combo => combo.name === e.target.value);
          if (combo) save(combo.stack);
        }}>
          <option value="">{t.reuse}</option>
          {library?.combos.map(c => <option key={c.name}>{c.name}</option>)}
        </select>
      </div>
      <p role="status">{error || (library && !library.podReady ? t.config : stale ? t.stale : !supported ? t.readonly : '')}</p>
      <h3>{t.preview} · {t.seed} {data.seed}</h3>
      {reference && <p>{t.h3.draft}</p>}
      <pre>{preview}{'\n'}{active.map(s => s.name + ' × ' + s.strength + ' → ')}Turbo × 1</pre>
      {reference ? <>
        <p>{t.arms}</p>
        {!manual && <p>{t.manual}</p>}
        <label><input type="checkbox" checked={approve} onChange={() => confirm(!approve)} /> {t.jobs.replace('{seconds}', String(2 * seconds))}</label>
        <Button variant="plain" className="primary" disabled={!approve || !manual || !supported || !active.length || stale || data.seed === undefined ||
          data.status === 'running' || data.status === 'queued'} onClick={() => { close(); void run(node.id, { loraCompare: seconds }); }}>{t.compare}</Button>
      </> : frames && <p>{t.single}</p>}
      {pair && <>
        <h3>{t.history}</h3>
        <div className="lr-pair">{takes.map((idx, i) => {
          const take = history[idx];
          const asset = take?.outputAssets?.[0];
          return asset ? <div key={take.id}>
            <video muted playsInline controls ref={v => { videos.current[i] = v; }} src={api.getAssetFileUrl(project, asset)} />
            <Button variant="plain" onClick={() => { close(); void choose(node.id, idx); }}>{t.select} {take.lora?.comparison?.arm} · {((take.durationMs ?? 0) / 1000).toFixed(1)}s</Button>
          </div> : <p key={i}>{t.pending}</p>;
        })}</div>
        <Button variant="plain" onClick={() => videos.current.forEach(v => { if (v) { v.currentTime = 0; void v.play().catch(() => setError(t.error)); } })}>{t.play}</Button>
        <Button variant="plain" onClick={() => videos.current.forEach(v => v?.pause())}>{t.pause}</Button>
        <pre>{compared?.prompt}{'\n'}{t.seed} {compared?.seed}{'\n'}
          {compared?.stack.map(slot => slot.name + ' ? ' + slot.strength).join(' + ')}</pre>
      </>}
    </dialog>}
  </>;
}
