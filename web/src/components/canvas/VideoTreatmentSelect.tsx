import { useStoryboardPreview } from './useStoryboardPreview';
import { storyboardSource } from '@shared/storyboard-source';
import { h3Opening } from '@shared/h3-opening';
import { useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { storyboardPlan } from '@shared/storyboard-plan';
import { resolveTreatment, resolveSensitiveWriter, sensitiveWriter } from '@shared/treatment';
import { isModelAvailable } from '@shared/model-capabilities';
import type { CanvasNode, ModelDescriptor } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';

export function dockTreatment(node: CanvasNode, canvas: Parameters<typeof resolveTreatment>[0]) {
  const state = resolveTreatment(canvas, node);
  const script = node.type === 'script' || node.type === 'director';
  return { ...state, writer: script && state.sensitive ? resolveSensitiveWriter(node.data.sensitiveWriter) : undefined };
}

export function writerPresentation(writer: ReturnType<typeof dockTreatment>['writer'], models: ModelDescriptor[]) {
  const selectedWriter = writer && models.find(m => m.id === writer.model && m.providerId === writer.providerId);
  const writerLabel = writer?.model === sensitiveWriter.model ? 'Gemini 3 Flash Preview' : selectedWriter?.displayName || writer?.model;
  return { selectedWriter, writerLabel };
}

export function WriterHint({ node, models }: { node: CanvasNode; models: ModelDescriptor[] }) {
  const copy = useI18n().videoTreatment;
  const update = useAppStore(s => s.updateNode);
  const blocks = node.type === 'video' ? undefined : storyboardSource(node.data.prompt ?? '')?.blocks;
  const active = resolveSensitiveWriter(node.data.sensitiveWriter);
  const choices = models.filter(m => isModelAvailable(m) &&
    (m.id !== sensitiveWriter.model || m.providerId !== sensitiveWriter.providerId));
  const index = choices.findIndex(m => m.id === active.model && m.providerId === active.providerId);
  const missing = index < 0 && (active.model !== sensitiveWriter.model || active.providerId !== sensitiveWriter.providerId);
  return (
    <div className="otv-subtle" data-testid="dock-writer" style={{ padding: '0 var(--od-space-12)', fontSize: 'var(--od-text-sm)' }}>
      {node.type !== 'video' ? copy.writer + ' · ' + active.providerId + ' / ' + active.model :
        <label>{copy.assistant} <select className="otv-chip" data-testid="dock-assistant-model"
          value={missing ? -2 : index} disabled={['running', 'queued'].includes(node.data.status ?? '')}
          onChange={event => {
            const m = choices[Number(event.target.value)];
            update(node.id, { sensitiveWriter: m ? { model: m.id, providerId: m.providerId } : sensitiveWriter });
          }}>
          <option value={-1}>OpenRouter · Gemini 3 Flash Preview</option>
          {missing && <option value={-2} disabled>{active.providerId} · {active.model}</option>}
          {choices.map((m, i) => <option key={m.providerId + ':' + m.id} value={i}>{m.providerId} · {m.displayName || m.id}</option>)}
        </select></label>}
      {blocks && <Button type="button" size="xs" variant="plain" data-testid="import-source-shots"
        disabled={node.data.status === 'running' || node.data.status === 'queued'}
        onClick={() => {
          const store = useAppStore.getState();
          const script = store.addNode('script', { data: {
            label: copy.sourceDraft, mode: 'manual', status: 'idle', prompt: node.data.prompt,
            scriptTreatment: node.data.scriptTreatment, sensitiveWriter: node.data.sensitiveWriter,
            scriptDurationSec: blocks.reduce((sum, shot) => sum + shot.durationSec, 0),
            scriptShots: blocks.map(shot => ({ ...shot, id: 'shot-' + shot.index, scene: shot.storyEvent, visualPrompt: '' })),
          } });
          if (script) store.selectNode(script.id);
        }}>{copy.importSource}</Button>}
    </div>
  );
}

export function VideoTreatmentSelect({ node, disabled, treatment }: { treatment: ReturnType<typeof resolveTreatment>; node: CanvasNode; disabled: boolean }) {
  const script = node.type === 'script' || node.type === 'director';
  const field = script ? 'scriptTreatment' : 'videoTreatment';
  const { videoTreatment: copy, app } = useI18n();
  const preview = useRef<HTMLDialogElement>(null);
  const updateNode = useAppStore(s => s.updateNode);
  const autoLabel = treatment.inherited ? copy.inherited : treatment.sensitive && treatment.treatment === 'auto' ? copy.resolved : copy.auto;
  const canvas = useAppStore(s => s.getActiveCanvas());
  const plan = storyboardPlan(canvas, node);
  const [open, setOpen] = useState(false);
  const story = useStoryboardPreview(node, plan, open);
  const opening = h3Opening(canvas, node);
  const title = opening ? copy.h3Preview : copy.preview;
  return <>
    {(script || (plan?.local && plan.mode !== 'bound')) && <select className="otv-chip" data-testid="storyboard-mode"
      aria-label={copy.renderMode} disabled={disabled} value={plan?.mode ?? node.data.storyboardMode ?? 'whole'}
      onChange={e => updateNode(node.id, { storyboardMode: e.target.value === 'independent' ? 'independent' : e.target.value === 'per-shot' ? 'per-shot' : 'whole' })}>
      <option value="whole">{copy.whole}</option>
      <option value="per-shot">{copy.perShot}</option>
      <option value="independent">{copy.independent}</option>
    </select>}
    {(plan?.mode === 'independent' || (script && node.data.storyboardMode === 'independent' && !!node.data.scriptShots?.length)) &&
      <Button type="button" size="xs" variant="primary" data-testid="independent-run" disabled={disabled}
        onClick={() => void useAppStore.getState().runNode(node.id)}>{copy.runIndependent}</Button>}
    {plan && <span data-testid="storyboard-spec">{plan.error ?? [plan.durationSec + 's', plan.video.data.model,
      plan.segments.map(s => s.durationSec + 's').join(' + ')].join(' · ')}</span>}
    {opening && <select className="otv-chip" data-testid="h3-opening" aria-label={copy.h3Preview}
      disabled={disabled} value={opening.mode} onChange={event => {
        const h3ShotOnly = event.target.value === 'image-to-video';
        updateNode(node.id, { h3ShotOnly, mode: event.target.value,
          model: h3ShotOnly ? 'local/minimax-h3-fl2va' : 'local/minimax-h3-ref2va' });
      }}>
      <option value="reference-to-video">{copy.h3References}</option>
      <option value="image-to-video">{copy.h3Frame}</option>
    </select>}
    {(opening || (plan?.local && !plan.error)) && <>
      <Button type="button" size="xs" variant="plain" data-testid="storyboard-preview-open"
        style={{ whiteSpace: 'nowrap' }} onClick={() => { setOpen(true); preview.current?.showModal(); }}>{title}</Button>
      <dialog ref={preview} onClose={() => setOpen(false)} data-testid="storyboard-preview" aria-label={title}
        className="nowheel nodrag" style={{ width: 'min(680px, 88vw)', color: 'var(--otv-text-1)', background: 'var(--otv-surface-1)' }}>
        <Button type="button" size="xs" variant="plain" onClick={() => preview.current?.close()}>{app.close}</Button>
        {opening?.entries.map(({ source, asset }, i) => <div key={source.id}>
          {opening.prefix ? '<Picture ' + (i + 1) + '>' : copy.h3Frame} · {source.data.label} · {asset.name}
        </div>)}
        {plan?.manifest.map(ref => <div key={ref.label}>
          {ref.label} {ref.kind === 'video' && ref.soundtrack} {ref.input.name}
        </div>)}
        <pre style={{ maxHeight: '65vh', overflow: 'auto', whiteSpace: 'pre-wrap', userSelect: 'text', lineHeight: 1.6 }}>
          {plan ? story : (opening?.prefix ?? '') + (node.data.prompt?.trim() ?? '')}
        </pre>
      </dialog>
    </>}
    <select
      className="otv-chip"
      aria-label={script ? copy.scriptLabel : copy.label}
      data-testid={script ? 'dock-script-treatment' : 'dock-video-treatment'}
      disabled={disabled}
      value={node.data[field] ?? 'auto'}
      onChange={event => updateNode(node.id, {
        [field]: event.target.value === 'normal' ? 'normal' : event.target.value === 'sensitive' ? 'sensitive' : 'auto',
      })}
    >
      <option value="auto">{autoLabel}</option>
      <option value="normal">{copy.normal}</option>
      <option value="sensitive">{copy.sensitive}</option>
    </select>
  </>;
}
