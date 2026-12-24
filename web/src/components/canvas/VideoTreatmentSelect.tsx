import { storyboardPlan, storyboardPreview } from '@shared/storyboard-plan';
import { resolveTreatment, sensitiveWriter } from '@shared/treatment';
import type { CanvasNode } from '@shared/types';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';

export function dockTreatment(node: CanvasNode, canvas: Parameters<typeof resolveTreatment>[0]) {
  const state = resolveTreatment(canvas, node);
  const flashWriter = (node.type === 'script' || node.type === 'director') && state.sensitive;
  return { ...state, flashWriter, writer: flashWriter ? sensitiveWriter : undefined };
}

export function WriterHint({ script }: { script: boolean }) {
  const copy = useI18n().videoTreatment;
  return (
    <div className="otv-subtle" data-testid="dock-writer" style={{ padding: '0 var(--od-space-12)', fontSize: 'var(--od-text-sm)' }}>
      {script ? copy.writer : copy.assistant}
    </div>
  );
}

export function VideoTreatmentSelect({ node, disabled, treatment }: { treatment: ReturnType<typeof resolveTreatment>; node: CanvasNode; disabled: boolean }) {
  const script = node.type === 'script' || node.type === 'director';
  const field = script ? 'scriptTreatment' : 'videoTreatment';
  const copy = useI18n().videoTreatment;
  const updateNode = useAppStore(s => s.updateNode);
  const autoLabel = treatment.inherited ? copy.inherited : treatment.sensitive && treatment.treatment === 'auto' ? copy.resolved : copy.auto;
  const canvas = useAppStore(s => s.getActiveCanvas());
  const plan = storyboardPlan(canvas, node);
  return <>
    {(script || (plan?.local && plan.mode !== 'bound')) && <select className="otv-chip" data-testid="storyboard-mode"
      aria-label={copy.renderMode} disabled={disabled} value={plan?.mode ?? node.data.storyboardMode ?? 'whole'}
      onChange={e => updateNode(node.id, { storyboardMode: e.target.value === 'per-shot' ? 'per-shot' : 'whole' })}>
      <option value="whole">{copy.whole}</option>
      <option value="per-shot">{copy.perShot}</option>
    </select>}
    {plan && <span data-testid="storyboard-spec">{plan.error ?? [plan.durationSec + 's', plan.video.data.model,
      plan.segments.map(s => s.durationSec + 's').join(' + ')].join(' · ')}</span>}
    {plan?.local && !plan.error && <details data-testid="storyboard-preview">
      <summary>{copy.preview}</summary>
      <pre className="nowheel nodrag" style={{ maxHeight: 240, maxWidth: 520, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
        {storyboardPreview(plan, treatment.treatment === 'sensitive')}
      </pre>
    </details>}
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
