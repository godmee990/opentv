import { adultScriptForVideo, syncAdultVideoContinuity } from '@shared/v2/canvas-adult-script';
import { startTask, taskKey, useElapsed, usePromptTask } from './adultProgress';
import { VisualStyleSelect } from './VisualStyleSelect';
import { inferProjectVisualStyle, resolveRecommendedLoraStrength, strengthAfterStyleChange } from '@shared/v2/visual-style';
import { canvasButton, canvasField, ImeSafeTextarea, ImeSafeInput } from './CanvasField';
import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { Badge } from 'open-design-ui/badge';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import type { AssetItem, CanvasDocument, CanvasNode } from '@shared/types';
import { adultInputs, compileCanvasAdultManifest, defaultAdultVideoConfig, upstreamVideoAsset,
  type AdultVideoConfig, type CanvasAdultReference } from '@shared/v2/canvas-adult';
import { projectQuality, qualityPresets } from '@shared/v2/quality';
import type { Lora, Transfer } from '@shared/v2/lab';
import { actions } from '@/api/actions';
import { api } from '@/api/client';
import { lab } from '@/api/lab';
import { v2 } from '@/api/v2';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import { AuditDrawer } from '@/v2/AuditLog';
import '@/v2/studio.css';
import { LazyStyle } from '../common/LazyStyle';
import adultCss from './dock-adult.css?inline';

export function ReferenceRole({ item, onChange }: {
  item: CanvasAdultReference;
  onChange: (role: CanvasAdultReference['role']) => void;
}) {
  const t = useI18n().canvasAdult;
  if (item.role === 'pose' || item.role === 'prev_last_frame') return <span>{t[item.role]}</span>;
  return <select {...canvasButton} aria-label={t.referenceRole + ' · ' + item.label} value={item.role}
    onChange={event => onChange(event.target.value as keyof typeof t.shortRoles)}>
    {Object.entries(t.shortRoles).map(([role, label]) => <option key={role} value={role}>{label}</option>)}
  </select>;
}

export function thumbnail(ref: CanvasAdultReference, projectId?: string | null) {
  if (ref.source === 'project_asset' && projectId) return api.getAssetFileUrl(projectId, ref.refId);
  if (ref.source === 'pose_image') return actions.image(ref.refId, true);
  if (ref.source === 'v2_asset') return lab.file(ref.refId);
}

export function ReferencePicker({ add, close }: { add: (ref: CanvasAdultReference) => void; close: () => void }) {
  const project = useAppStore(s => s.getActiveProject());
  const projectId = project?.id;
  const canvas = useAppStore(s => s.getActiveCanvas());
  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [role, setRole] = useState<CanvasAdultReference['role']>('character');
  const active = new Map<string, CanvasAdultReference>();
  const historical = new Map<string, CanvasAdultReference>();
  function include(group: typeof active, path: string | undefined, label: string, kind = role) {
    if (!path || !/\.(png|jpe?g|webp)$/i.test(path) || active.has(path)) return;
    group.set(path, { source: 'project_asset', id: path, refId: path, role: kind, label });
  }
  for (const node of canvas?.nodes ?? []) {
    if (node.type !== 'image') continue;
    for (const asset of node.data.outputAssets ?? []) {
      if (asset.kind === 'image') include(active, asset.relativePath, node.data.label || asset.name);
    }
  }
  for (const node of canvas?.nodes ?? []) {
    for (const take of node.data.takeHistory ?? []) {
      for (const asset of take.outputAssets ?? []) include(historical, asset.relativePath, asset.name);
    }
  }
  for (const entity of project?.entities ?? []) {
    if (!historical.has(entity.refAssetPath ?? '')) include(active, entity.refAssetPath, entity.name, entity.kind);
  }
  for (const asset of assets) include(historical, asset.relativePath, asset.name);
  const dialog = useRef<HTMLDialogElement>(null);
  const t = useI18n().canvasAdult;
  const [poses, setPoses] = useState(false);
  const [query, search] = useState('');
  const [items, setItems] = useState<CanvasAdultReference[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    if (projectId) void api.listAssets(projectId, 'image')
      .then(rows => { if (active) setAssets(rows); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [projectId]);
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    setItems([]);
    setError('');
    const load = async (): Promise<CanvasAdultReference[]> => poses
      ? (await actions.list()).flatMap(p => p.images.filter(i => i.downloadStatus === 'downloaded').map(i => ({
        source: 'pose_image' as const, id: i.imageId, refId: i.imageId, poseId: p.poseId, role: 'pose' as const,
        label: [p.nameZh, p.englishTitle, i.angleZh, i.angleEn].filter(Boolean).join(' · '),
      })))
      : (await v2.canvasAssets()).filter(a => a.mediaKind === 'image').map(a => ({
        source: 'v2_asset', id: a.id, refId: a.id, role: a.slotRole, label: a.label || a.fileName,
      }));
    void load().then(rows => { if (active) setItems(rows); }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [poses]);
  function filtered(group: typeof active) {
    return [...group.values()].filter(i => i.label.toLowerCase().includes(query.toLowerCase()));
  }
  const history = filtered(historical);
  function grid(rows: CanvasAdultReference[]) {
    return <div className="otv-h3-grid">
      {rows.map(i => <Button key={i.id} variant="plain" onClick={() => { add(i); close(); }}>
        <img loading="lazy" src={thumbnail(i, projectId)} alt="" />{i.label}
      </Button>)}
    </div>;
  }
  return <dialog ref={dialog} className="otv-h3-picker nowheel" onClose={close} aria-label={t.add}
    onKeyDown={e => e.stopPropagation()}>
    <div className="otv-h3-row">
      <Button size="xs" variant={poses ? 'secondary' : 'primary'} onClick={() => setPoses(false)}>{t.assets}</Button>
      <Button size="xs" variant={poses ? 'primary' : 'secondary'} onClick={() => setPoses(true)}>{t.poses}</Button>
      <input {...canvasField()} placeholder={t.search} value={query} onChange={e => search(e.target.value)} />
      <Button size="xs" variant="plain" onClick={close}>{t.close}</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!poses && active.size + historical.size > 0 && <>
      <label className="otv-h3-row">{t.projectImages}
        <select value={role} onChange={e => setRole(e.target.value as typeof role)}>
          {(['character', 'male', 'female', 'scene', 'prop'] as const).map(k => <option key={k} value={k}>{t[k]}</option>)}
        </select>
      </label>
      {grid(filtered(active))}
      {history.length > 0 && <details>
        <summary {...canvasButton}>{t.history} ({history.length})</summary>
        {grid(history)}
      </details>}
      <strong>{t.assets}</strong>
    </>}
    {grid(items.filter(i => i.label.toLowerCase().includes(query.toLowerCase())))}
  </dialog>;
}

function rank(l: Lora) {
  return (l.installStatus === 'installed' ? 4 : 0) + (l.rating === 'excellent' ? 2 : l.rating === 'good' ? 1 : 0);
}

export function DockAdultVideoPanel({ node, canvas, running }: { node: CanvasNode; canvas: CanvasDocument; running: boolean }) {
  const { canvasAdult: t, v2: { qualities } } = useI18n();
  const projectId = useAppStore(s => s.activeProjectId);
  const update = useAppStore(s => s.updateNode);
  const run = useAppStore(s => s.runNode);
  const project = useAppStore(s => s.getActiveProject());
  const aspect = project?.aspectRatio;
  const style = inferProjectVisualStyle({ project, canvas, node });
  const config = { ...defaultAdultVideoConfig(style), ...node.data.adultVideo };
  const { keys: qualityKeys, qualityPreset } = projectQuality(aspect, config.qualityPreset);
  config.qualityPreset = qualityPreset;
  const { references, continuityMode, loraId } = config;
  const attached = references.filter(r => r.source !== 'upstream_image_node');
  const connectedRoles = references.filter(r => r.source === 'upstream_image_node');
  function patch(data: Partial<AdultVideoConfig>) {
    const active = useAppStore.getState().getActiveCanvas();
    if (active?.id !== canvas.id) return;
    const current = active.nodes.find(n => n.id === node.id);
    if (!current) return;
    const reset = data.references || data.visualStyle
      ? { ref2vaPromptZh: '', ref2vaPromptEn: '', ref2vaZhDirty: false, expandTraceId: null, translateTraceId: null }
      : undefined;
    update(node.id, { adultVideo: { ...config, ...current.data.adultVideo, qualityPreset, ...reset, ...data } },
      true, !!data.continuityMode, data.continuityMode ? syncAdultVideoContinuity : undefined);
  }
  const [picker, setPicker] = useState(false);
  const [loras, setLoras] = useState<Lora[]>([]);
  const [query, search] = useState('');
  const [transfer, setTransfer] = useState<Transfer>();
  const [english, setEnglish] = useState(false);
  const [trace, setTrace] = useState('');
  const task = usePromptTask(node.id);
  const busy = !!task && !task.end;
  const elapsed = useElapsed(task?.start, task?.end);
  const translating = task?.action === 'translating';
  const expanding = busy && !translating && task.action !== 'rendering';
  const seconds = ' · ' + elapsed + 's';
  const [error, setError] = useState('');
  const lora = loras.find(l => l.id === loraId);
  const { images, video } = adultInputs(canvas, node.id);
  const locked = continuityMode === 'prev_last_frame_first';
  let manifest: ReturnType<typeof compileCanvasAdultManifest> = [];
  let overflow = false;
  try {
    manifest = compileCanvasAdultManifest(images, video, references, continuityMode);
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    overflow = true;
  }
  const blocked = overflow ? t.limit : !video && continuityMode !== 'none' ? t.needVideo
    : loraId && lora?.installStatus !== 'installed' ? t.needInstall
    : !config.ref2vaPromptEn.trim() && !(locked && node.data.prompt?.trim()) ? t.missing : '';
  useEffect(() => {
    void lab.loras().then(rows => setLoras(rows.filter(l => l.catalogRole === 'lora' && l.rating !== 'rejected')
      .sort((a, b) => rank(b) - rank(a)))).catch(err => setError(err.message));
  }, []);
  useEffect(() => {
    if (!loraId || (transfer?.status ?? lora?.installStatus) !== 'downloading') return;
    let active = true;
    const timer = window.setTimeout(() => void lab.transfer(loraId).then(next => {
      if (active) setTransfer(next);
    }).catch(err => { if (active) setError(err.message); }), 1200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [transfer, loraId, lora?.installStatus]);
  useEffect(() => {
    if (transfer?.status === 'installed') setLoras(rows => rows.map(l => l.id === loraId ? { ...l, installStatus: 'installed' } : l));
    if (transfer?.error) setError(transfer.error);
  }, [transfer, loraId]);
  function move(index: number, delta: number) {
    const next = attached.slice();
    const [item] = next.splice(index, 1);
    if (delta) next.splice(index + delta, 0, item);
    patch({ references: [...next, ...connectedRoles] });
  }
  async function generate(translate: boolean) {
    const state = useAppStore.getState();
    if (!projectId || !await state.requestConfirmation(translate ? t.confirmTranslate : t.confirm)) return;
    setError('');
    const finish = startTask(taskKey(node.id), translate ? 'translating' : 'generating');
    try {
      if (translate) {
        const r = await v2.translateVideo(config.ref2vaPromptZh, style);
        patch({ translateTraceId: r.traceId, ...(r.status === 'ok' && { ref2vaPromptEn: r.ref2vaPromptEn, ref2vaZhDirty: false }) });
        if (r.status !== 'ok') throw new Error(r.upstreamError?.message || t.failed);
        setEnglish(true);
      } else {
        await state.saveCanvas(projectId, canvas.id, true);
        const r = await v2.expandVideo({ projectId, canvasId: canvas.id, nodeId: node.id, prompt: node.data.prompt, adultVideo: config });
        patch({ expandTraceId: r.expandTraceId, translateTraceId: r.translateTraceId,
          ...(r.ref2vaPromptEn && { ref2vaPromptEn: r.ref2vaPromptEn }),
          ...(r.ref2vaPromptZh && { ref2vaPromptZh: r.ref2vaPromptZh, ref2vaZhDirty: false }) });
        if (r.status !== 'ok') throw new Error(r.upstreamError?.message || t.failed);
        setEnglish(false);
      }
      finish();
    } catch (err) {
      finish(err instanceof Error ? err.message : t.failed);
    }
  }
  return <div className="otv-h3 nowheel nodrag" onKeyDown={e => e.stopPropagation()}>
    <LazyStyle id="dock-adult" css={adultCss} />
    <fieldset disabled={busy || running}>
      <div className="otv-h3-row">
        <Button size="xs" variant="secondary" disabled={overflow || manifest.length >= 9} onClick={() => setPicker(true)}>{t.add}</Button>
        <Badge size="sm" variant="neutral">{manifest.length}/9</Badge>
        {video && <span>{t.prev_last_frame} · {video.data.label}</span>}
      </div>
      <div className="otv-h3-strip">
        {(overflow ? attached.map(r => ({ ...r, refTag: '' })) : manifest).map(ref => {
          const i = attached.findIndex(r => r.source === ref.source && r.refId === ref.refId);
          const upstream = canvas.nodes.find(n => n.id === ref.refId);
          const frame = ref.source === 'upstream_video_last_frame';
          const file = frame ? upstreamVideoAsset(upstream) : upstream?.data.outputAssets?.find(a => a.kind === 'image')
            ?? upstream?.data.inputAssets?.find(a => a.kind === 'image');
          const url = frame ? projectId && file && v2.lastFrameUrl(projectId, file.relativePath, config.continuityFrameOffsetSec)
            : thumbnail(ref, projectId) || (file && api.getAssetFileUrl(projectId, file));
          return <div key={ref.source + ref.refId} title={ref.label}>
            {url ? <img src={url} alt={ref.label} /> : <span className="otv-h3-placeholder" aria-hidden="true">—</span>}
            <ReferenceRole item={ref} onChange={role => {
              const next = references.slice();
              const index = next.findIndex(r => r.source === ref.source && r.refId === ref.refId);
              if (index < 0) next.push({ source: ref.source, id: ref.id, refId: ref.refId, label: ref.label, role });
              else next[index] = { ...next[index], role };
              patch({ references: next, expandTraceId: null });
            }} />
            <span>{ref.refTag}</span>
            {i >= 0 && <div>
              <Button size="xs" variant="plain" aria-label={t.left} disabled={!i} onClick={() => move(i, -1)}>←</Button>
              <Button size="xs" variant="plain" aria-label={t.right} disabled={i === attached.length - 1} onClick={() => move(i, 1)}>→</Button>
              <Button size="xs" variant="plain" aria-label={t.remove} onClick={() => move(i, 0)}>×</Button>
            </div>}
          </div>;
        })}
      </div>
      <div className="otv-h3-row">
        <input {...canvasField()} placeholder={t.search + ' LoRA'} value={query} onChange={e => search(e.target.value)} />
        <select aria-label="LoRA" disabled={transfer?.status === 'downloading'} value={loraId ?? ''} onChange={e => {
          const item = loras.find(l => l.id === e.target.value);
          setTransfer(undefined);
          patch({ loraId: item?.id ?? null, loraName: item?.displayName || item?.fileName, customTriggerWords: null,
            loraStrength: resolveRecommendedLoraStrength(style, item?.defaultStrength) });
        }}>
          <option value="">{t.none}</option>
          {loras.filter(l => l === lora || (l.displayName + l.fileName).toLowerCase().includes(query.toLowerCase())).map(l =>
            <option key={l.id} value={l.id}>{[l.displayName || l.fileName, l.quality?.qualityTier,
              l.rating && l.rating !== 'rejected' ? t[l.rating] : t.unrated, l.installStatus === 'installed' && t.installed].filter(Boolean).join(' · ')}</option>)}
        </select>
        {lora && lora.installStatus !== 'installed' && <Button size="xs" disabled={transfer?.status === 'downloading'}
          onClick={() => void lab.install(lora.id).then(setTransfer).catch(err => setError(err.message))}>{t.install}</Button>}
      </div>
      {transfer?.status === 'downloading' && <progress max={100} value={transfer.percent} />}
      {lora && <div className="otv-h3-row">
        <label>{t.strength}<input {...canvasField()} type="number" min={0} max={2} step={0.05} value={config.loraStrength}
          onChange={e => patch({ loraStrength: Math.max(0, Math.min(2, +e.target.value)) })} /></label>
        <label><input {...canvasField()} type="checkbox" checked={config.useLoraCard} onChange={e => patch({ useLoraCard: e.target.checked })} />{t.card}</label>
        <label><input {...canvasField()} type="checkbox" checked={config.includeTriggerWords} onChange={e => patch({ includeTriggerWords: e.target.checked })} />{t.triggers}</label>
        <ImeSafeInput aria-label={t.triggers} disabled={!config.includeTriggerWords} value={config.customTriggerWords ?? lora.triggerWords}
          onCommit={text => patch({ customTriggerWords: text })} />
      </div>}
      <div className="otv-h3-row">
        <VisualStyleSelect value={config.visualStyle} resolved={style} change={visualStyle => {
          const next = inferProjectVisualStyle({ project, canvas,
            node: { ...node, data: { ...node.data, adultVideo: { ...config, visualStyle } } } });
          patch({ visualStyle, loraStrength: strengthAfterStyleChange(style, next, config.loraStrength, lora?.defaultStrength) });
        }} />
        <select aria-label={t.quality} value={config.qualityPreset} onChange={e => patch({ qualityPreset: e.target.value as AdultVideoConfig['qualityPreset'] })}>
          {qualityKeys.map(key => <option key={key} value={key}>{qualities[key]} · {qualityPresets[key].width}×{qualityPresets[key].height}</option>)}
        </select>
        <select aria-label={t.duration} value={config.durationSec} onChange={e => patch({ durationSec: +e.target.value })}>
          {Array.from({ length: 11 }, (_, i) => <option key={i} value={5 + i}>{5 + i}s</option>)}
        </select>
        <input {...canvasField()} type="number" min={0} placeholder={t.seed} value={node.data.seed ?? ''}
          onChange={e => update(node.id, { seed: e.target.value ? Math.max(0, Math.floor(+e.target.value)) : undefined })} />
        <select value={config.jobType} onChange={e => patch({ jobType: e.target.value === 'replacement' ? 'replacement' : 'standard' })}>
          <option value="standard">{t.standard}</option><option value="replacement">{t.replacement}</option>
        </select>
      </div>
      {(video || continuityMode !== 'none' || adultScriptForVideo(canvas, node)) && <div className="otv-h3-row">
        <label>{t.continuity}<select value={continuityMode} onChange={e => patch({ continuityMode: e.target.value as typeof continuityMode })}>
          <option value="none">{t.independent}</option><option value="prev_last_frame">{t.soft}</option>
          <option value="prev_last_frame_first">{t.hard}</option>
        </select></label>
        {continuityMode !== 'none' && <label>{t.offset}<input {...canvasField()} type="number" min={0} max={15} step={0.05}
          value={config.continuityFrameOffsetSec} onChange={e => patch({ continuityFrameOffsetSec: Math.min(15, Math.max(0, +e.target.value)) })} /></label>}
        <small>{locked ? t.hardHint : t.hint}</small>
      </div>}
      <ImeSafeTextarea rows={2} placeholder={t.draft} value={node.data.prompt ?? ''} onCommit={text => update(node.id, { prompt: text })} />
      <div className="otv-h3-row">
        <Button size="xs" variant="secondary" disabled={overflow || !node.data.prompt?.trim()} aria-busy={expanding} onClick={() => void generate(false)}>{expanding ? t.generating + seconds : t.expand}</Button>
        <Button size="xs" variant="secondary" disabled={!config.ref2vaPromptZh.trim()} aria-busy={busy && translating} onClick={() => void generate(true)}>{busy && translating ? t.translating + seconds : t.translate}</Button>
      </div>
      {task && !task.cancelled && task.action !== 'rendering' && <div className="otv-prompt-progress" role={task.error ? 'alert' : 'status'}>
        {task.error || (busy ? translating ? t.translateStage : t.expandStage : translating ? t.translated : t.expanded)}{seconds}
        {busy && <progress aria-label={t.waiting} />}
      </div>}
      <Tabs value={english ? 'en' : 'zh'} variant="pill" size="mini" onValueChange={v => setEnglish(v === 'en')}>
        <TabsList><TabsIndicator /><TabsTrigger value="zh">{t.zh}</TabsTrigger><TabsTrigger value="en">{t.en}</TabsTrigger></TabsList>
      </Tabs>
      <ImeSafeTextarea rows={5} aria-label={english ? t.en : t.zh} value={english ? config.ref2vaPromptEn : config.ref2vaPromptZh}
        onCommit={text => patch(english ? { ref2vaPromptEn: text } : { ref2vaPromptZh: text, ref2vaZhDirty: true })} />
    </fieldset>
    {config.ref2vaZhDirty && <small>{t.dirty}</small>}
    {error && <span role="alert">{error}</span>}
    <div className="otv-h3-row">
      {[config.expandTraceId, config.translateTraceId].map(id => id &&
        <Button key={id} title={id} size="xs" variant="plain" onClick={() => setTrace(id)}>{t.trace} · {id.slice(0, 6)}</Button>)}
      {blocked && <small>{blocked}</small>}
      {blocked === t.missing && <Button size="xs" variant="secondary" disabled={busy || running || !node.data.prompt?.trim()}
        onClick={() => void generate(false)} aria-busy={expanding}>{expanding ? t.generating + seconds : t.quickExpand}</Button>}
      <Button data-testid="dock-run-btn" size="xs" variant="primary" disabled={!!blocked || busy || running}
        loading={running} title={blocked} onClick={() => void run(node.id)}>{t.generate}</Button>
    </div>
    {picker && <ReferencePicker close={() => setPicker(false)} add={ref => {
      if (!references.some(r => r.source === ref.source && r.refId === ref.refId)) patch({ references: [...references, ref] });
    }} />}
    {trace && <AuditDrawer trace={trace} onClose={() => setTrace('')} />}
  </div>;
}
