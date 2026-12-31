import { VisualStyleSelect } from './VisualStyleSelect';
import { inferProjectVisualStyle, resolveRecommendedLoraStrength } from '@shared/v2/visual-style';
import { canvasField, ImeSafeTextarea, ImeSafeInput } from './CanvasField';
import { syncAdultScript } from '@shared/v2/canvas-adult-script';
import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { Badge } from 'open-design-ui/badge';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import type { CanvasNodeData, ScriptShot } from '@shared/types';
import { adultInputs, defaultAdultDirectorConfig, defaultAdultVideoConfig } from '@shared/v2/canvas-adult';
import { groupDirectorLoras, type StoryBible } from '@shared/v2/director-studio';
import type { Lora } from '@shared/v2/lab';
import { projectQuality, qualityPresets } from '@shared/v2/quality';
import { actions } from '@/api/actions';
import { v2 } from '@/api/v2';
import { lab } from '@/api/lab';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import { AuditDrawer } from '@/v2/AuditLog';
import { LazyStyle } from '../common/LazyStyle';
import { ReferencePicker, ReferenceRole, thumbnail } from './DockAdultVideoPanel';
import adultCss from './dock-adult.css?inline';

type Props = { id: string; data: CanvasNodeData };

export function Rating({ id, data }: Props) {
  const t = useI18n().canvasAdult;
  const update = useAppStore(s => s.updateNode);
  const aspect = useAppStore(s => s.getActiveProject()?.aspectRatio);
  function videoRating(value: string): Partial<CanvasNodeData> {
    if (value !== 'adult') return { contentRating: 'normal' };
    const state = useAppStore.getState();
    const canvas = state.getActiveCanvas();
    const style = inferProjectVisualStyle({ project: state.getActiveProject(), canvas, node: canvas?.nodes.find(n => n.id === id) });
    return { contentRating: 'adult', adultVideo: data.adultVideo ?? defaultAdultVideoConfig(style) };
  }
  const video = data.nodeType === 'video';
  return <div className="nodrag">
    <Tabs variant="pill" size="mini" value={data.contentRating ?? 'normal'}
      onValueChange={value => update(id, video ? videoRating(value) : value === 'adult'
        ? { contentRating: 'adult', adultDirector: data.adultDirector ?? defaultAdultDirectorConfig(aspect) }
        : { contentRating: 'normal' }, true, true, value === 'adult' && data.nodeType === 'script' ? syncAdultScript : undefined)}>
      <TabsList aria-label={video ? t.mode : data.nodeType === 'director' ? t.director : t.script}>
        <TabsIndicator />
        <TabsTrigger value="normal">{t.normal}</TabsTrigger>
        <TabsTrigger value="adult">{video ? t.adult : t.adultMode}</TabsTrigger>
      </TabsList>
    </Tabs>
  </div>;
}

export function DirectorSettings({ id, data }: Props) {
  const { canvasAdult: t, v2: { qualities } } = useI18n();
  const aspect = useAppStore(s => s.getActiveProject()?.aspectRatio);
  const projectId = useAppStore(s => s.activeProjectId);
  const canvas = useAppStore(s => s.getActiveCanvas());
  const project = useAppStore(s => s.getActiveProject());
  const resolved = inferProjectVisualStyle({ project, canvas, node: canvas?.nodes.find(n => n.id === id) });
  const connected = canvas && adultInputs(canvas, id);
  const saved = data.adultDirector ?? defaultAdultDirectorConfig();
  const { keys: qualityKeys, qualityPreset } = projectQuality(aspect, saved.qualityPreset);
  const config = { ...saved, qualityPreset };
  const { storyBible: bible, references, planTraceId } = config;
  const [picker, show] = useState(false);
  const [trace, open] = useState('');
  const update = useAppStore(s => s.updateNode);
  const patch = (fields: Partial<typeof config>) => update(id, { adultDirector: { ...config, ...fields } }, true, false,
    data.nodeType === 'script' ? (graph, script, previous, options) =>
      syncAdultScript(graph, script, previous, { ...options, previousStyle: resolved }) : undefined);
  const story = (fields: Partial<StoryBible>) => patch({ storyBible: { ...bible, ...fields } });
  return <div className="otv-h3 nodrag nowheel">
    <LazyStyle id="dock-adult" css={adultCss} />
    {data.nodeType === 'director' ? <div className="otv-h3-row">
      <label>{t.target}<input {...canvasField()} type="number" min={10} max={180} value={bible.targetDurationSec}
        onChange={e => story({ targetDurationSec: +e.target.value })}
        onBlur={() => story({ targetDurationSec: Math.max(10, Math.min(180, Math.round(bible.targetDurationSec))) })} /></label>
      <label>{t.loraPool}<select value={bible.loraPoolPolicy}
        onChange={e => story({ loraPoolPolicy: e.target.value as StoryBible['loraPoolPolicy'] })}>
        {(['curated_first', 'installed_only', 'all_active'] as const).map(k => <option key={k} value={k}>{t[k]}</option>)}
      </select></label>
    </div> : <details><summary>{t.bible} · {bible.targetDurationSec}s</summary>
      {(['premise', 'castNotes', 'wardrobeProgression', 'sceneDescription', 'lightingStyle', 'cameraStyle', 'soundscapeTone'] as const)
        .map(k => <label key={k}>{t[k]}<ImeSafeTextarea rows={2} value={bible[k]} onCommit={text => story({ [k]: text })} /></label>)}
    </details>}
    <div className="otv-h3-row">
      <VisualStyleSelect value={config.visualStyle} resolved={resolved}
        change={visualStyle => patch({ visualStyle, storyBible: { ...bible, visualStyle } })} />
      <label>{t.quality}<select value={config.qualityPreset}
        onChange={e => patch({ qualityPreset: e.target.value as typeof config.qualityPreset })}>
        {qualityKeys.map(k => <option key={k} value={k}>{qualities[k]} · {qualityPresets[k].width}×{qualityPresets[k].height}</option>)}
      </select></label>
      <Button size="xs" onClick={() => show(true)}>{t.add}</Button>
      {planTraceId && <Button size="xs" title={planTraceId} onClick={() => open(planTraceId)}>{t.trace} · {planTraceId.slice(0, 8)}</Button>}
    </div>
    {data.nodeType === 'director' && !connected?.images.length && !connected?.video &&
      !references.some(r => ['male', 'female', 'character', 'prev_last_frame'].includes(r.role)) &&
      <small role="status">{t.missingSubjects}</small>}
    <div className="otv-h3-strip">{references.map(ref => <div key={ref.id} className="otv-h3-reference" title={ref.label}>
      <img className="nodrag nopan" draggable={false} src={thumbnail(ref, projectId)} alt={ref.label} />
      <span>{ref.label}</span>
      <ReferenceRole item={ref} onChange={role => patch({
        references: references.map(r => r === ref ? { ...r, role } : r),
      })} />
      <Button size="xs" variant="plain" aria-label={t.remove} title={t.remove}
        onClick={() => patch({ references: references.filter(r => r !== ref) })}>×</Button>
    </div>)}</div>
    {picker && <ReferencePicker close={() => show(false)} add={ref => {
      if (!references.some(r => r.id === ref.id)) patch({ references: [...references, ref] });
    }} />}
    {trace && <AuditDrawer trace={trace} onClose={() => open('')} />}
  </div>;
}

export function BatchPrompts({ id, data }: Props) {
  const t = useI18n().canvasAdult;
  const [progress, setProgress] = useState(0);
  const [elapsed, tick] = useState(0);
  const [error, report] = useState('');
  const [trace, open] = useState('');
  const shots = data.scriptShots ?? [];
  async function expand() {
    const state = useAppStore.getState();
    const { activeProjectId: projectId, activeCanvasId: canvasId } = state;
    if (!projectId || !canvasId || !await state.requestConfirmation(t.batchConfirm)) return;
    tick(0);
    report('');
    const timer = window.setInterval(() => tick(n => n + 1), 1000);
    try {
      for (const [i, shot] of shots.entries()) {
        setProgress(i + 1);
        const active = useAppStore.getState();
        if (active.activeCanvasId !== canvasId || active.activeProjectId !== projectId) break;
        if (!await active.flushBeforeMutation(projectId, canvasId)) break;
        const result = await v2.expandScript({ projectId, canvasId, scriptNodeId: id, shotId: shot.id, force: true });
        active.applyRemoteCanvas(projectId, canvasId, result);
      }
    } catch (err) {
      report(err instanceof Error ? err.message : t.failed);
    } finally {
      window.clearInterval(timer);
      setProgress(0);
    }
  }
  return <div className="nodrag">
    <Button variant="primary" size="sm" disabled={!!progress || !shots.length} onClick={() => void expand()}>
      {progress ? t.waiting + ' ' + progress + '/' + shots.length + ' · ' + elapsed + 's' : t.batch}
    </Button>
    {shots.map(s => s.expandTraceId && <Button key={s.id} size="xs" title={s.expandTraceId}
      onClick={() => open(s.expandTraceId!)}>{t.trace} #{s.index}</Button>)}
    {error && <p role="alert">{error}</p>}
    {trace && <AuditDrawer trace={trace} onClose={() => open('')} />}
  </div>;
}

export function useShotLoras(active: boolean) {
  const [loras, set] = useState<Lora[]>([]);
  const toast = useAppStore(s => s.pushToast);
  useEffect(() => {
    if (active) void lab.loras().then(rows => set(groupDirectorLoras(rows).others)).catch(err => toast(err.message, 'error'));
  }, [active, toast]);
  return loras;
}

export function ShotBadges({ shot, loras }: { shot: ScriptShot; loras: Lora[] }) {
  const t = useI18n().canvasAdult;
  const item = loras.find(l => l.id === shot.loraId);
  return <span className="otv-shot-badges">
    <Badge>{item ? (item.displayName || item.fileName) + ' · ' + (item.installStatus === 'installed' ? t.installed : t.missingInstall) : shot.loraId || t.none}</Badge>
    <Badge>{shot.continuityMode === 'prev_last_frame_first' ? t.hard : shot.continuityMode === 'prev_last_frame' ? t.soft : t.independent}</Badge>
    <Badge>{shot.ref2vaPromptEn && shot.ref2vaPromptZh ? t.ready : t.draftStatus}</Badge>
  </span>;
}

export function ShotFields({ shot, change }: { shot: ScriptShot; change: (shot: ScriptShot) => void }) {
  const t = useI18n().canvasAdult;
  const loras = useShotLoras(true);
  const [poses, set] = useState<Awaited<ReturnType<typeof actions.list>>>([]);
  const [error, report] = useState('');
  useEffect(() => { void actions.list().then(set).catch(err => report(err.message)); }, []);
  const patch = (fields: Partial<ScriptShot>) => change({ ...shot, ...fields });
  return <>
    <label>LoRA<select className="otv-input" name="lora" value={shot.loraId ?? ''} onChange={e => {
      const item = loras.find(l => l.id === e.target.value);
      patch({ loraId: item?.id ?? null, customTriggerWords: item?.triggerWords ?? null, loraStrength: resolveRecommendedLoraStrength(shot.visualStyle, item?.defaultStrength) });
    }}>
      <option value="">{t.none}</option>
      {loras.map(l => <option key={l.id} value={l.id}>{l.displayName || l.fileName} · {l.installStatus === 'installed' ? t.installed : t.missingInstall}</option>)}
    </select></label>
    <label>{t.strength}<input {...canvasField('otv-input')} type="number" min={0} max={2} step={0.05} value={shot.loraStrength ?? 0.8}
      onChange={e => patch({ loraStrength: +e.target.value })} /></label>
    <label>{t.triggers}<input {...canvasField()} type="checkbox" checked={shot.includeTriggerWords !== false}
      onChange={e => patch({ includeTriggerWords: e.target.checked })} />
      <ImeSafeInput className="otv-input" value={shot.customTriggerWords ?? ''} onCommit={text => patch({ customTriggerWords: text })} /></label>
    <label>{t.poses}<select className="otv-input" value={shot.poseImageId ?? ''} onChange={e => {
      const pose = poses.find(p => p.images.some(i => i.imageId === e.target.value));
      patch({ poseId: pose?.poseId ?? null, poseImageId: e.target.value || null });
    }}>
      <option value="">—</option>
      {poses.flatMap(p => p.images.filter(i => i.downloadStatus === 'downloaded').map(i =>
        <option key={i.imageId} value={i.imageId}>{p.nameZh} {p.englishTitle} · {i.angleZh} {i.angleEn}</option>))}
    </select></label>
    {error && <p role="alert">{error}</p>}
    <label>{t.continuity}<select className="otv-input" name="continuity" disabled={shot.index === 1}
      value={shot.continuityMode ?? 'none'} onChange={e => patch({ continuityMode: e.target.value as ScriptShot['continuityMode'] })}>
      <option value="none">{t.independent}</option><option value="prev_last_frame">{t.soft}</option>
      <option value="prev_last_frame_first">{t.hard}</option>
    </select></label>
    <label>{t.transition}<ImeSafeInput className="otv-input" value={shot.transitionNote ?? ''} onCommit={text => patch({ transitionNote: text })} /></label>
  </>;
}
