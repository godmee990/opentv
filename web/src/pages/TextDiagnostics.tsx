import { useRef, useState, useLayoutEffect } from 'react';
import type { TextDiagnostics } from '@shared/openrouter-text';
import { useI18n } from '../store/useI18n';
import { requestCopy } from '../i18n/text-diagnostics';
import { useAppStore } from '../store/useAppStore';
import './text-diagnostics.css';

export function useRequestCopy() {
  const t = useI18n().modelLab;
  const copy = useAppStore(state => requestCopy[state.locale]);
  return { ...t, request: copy.request, errors: { ...t.errors, ...copy.errors } };
}

export type RequestSnapshot = { data: TextDiagnostics; system: string; user: string };

export function RequestDetails({ data, system, user, upstreamMessage, denialEvidence }: RequestSnapshot & {
  upstreamMessage?: string; denialEvidence?: import('@shared/lora').DenialEvidence;
}) {
  const t = useRequestCopy();
  const labels = t.request;
  const panel = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (open) panel.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  const rows = [
    [labels.at, data.at], [labels.phase, data.phase && labels.phases[data.phase]],
    [labels.body, data.bodyKind && labels.kinds[data.bodyKind]], [labels.ray, data.ray],
    upstreamMessage ? [labels.unverified, upstreamMessage]
      : denialEvidence?.fragments ? [labels.fragments, denialEvidence.fragments]
      : [labels.message, data.hasMessage == null ? undefined : data.hasMessage ? labels.present : labels.absent],
    [labels.reasons, denialEvidence?.reasons?.join(', ')], [labels.status, denialEvidence?.status],
    [labels.rawKind, data.rawKind && labels.kinds[data.rawKind]], [labels.providerStatus, data.providerStatus],
    [labels.blockReason, data.blockReason], [labels.guardrail, data.guardrailBlocked && labels.blocked],
    [labels.endpoint, data.endpoint], [labels.requested, data.model], [labels.returned, data.returnedModel],
    [labels.provider, data.provider], [labels.requestId, data.requestId], [labels.generationId, data.generationId],
    [labels.cost, data.cost], [labels.code, data.code], [labels.providerCode, data.providerCode],
    [labels.type, data.errorType], [labels.limit, data.limitSource],
  ];
  return <details ref={panel} className="text-diagnostics" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{labels.title}{data.http && <> · HTTP {data.http}</>}</summary>
    {open && <div>
      {data.reason && <p>{t.errors[data.reason]}</p>}
      <dl>{rows.map(([name, value]) => value != null && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <strong>{labels.parameters}</strong>
      <pre>{JSON.stringify(data.parameters, null, 2)}</pre>
      {system.trim() && <><strong>{t.system}</strong><pre>{system}</pre></>}
      <strong>{labels.user}</strong><pre>{user}</pre>
    </div>}
  </details>;
}
