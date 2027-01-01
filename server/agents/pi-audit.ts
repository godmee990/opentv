import { randomUUID } from 'node:crypto';
import type { LlmCallRecord } from '../../shared/v2/types.ts';
import { auditStore } from '../v2/llm-audit-store.ts';
import { redact } from '../v2/llm-gateway.ts';
import { AgentTurnError } from './turn-error.ts';

export async function auditPiResponse(dir: string, response: Response | undefined, model: string,
  key: string, adult: boolean, start: number) {
  const traceId = randomUUID();
  const record: LlmCallRecord = {
    traceId, timestamp: new Date(start).toISOString(), provider: 'openrouter', entryPoint: 'agent.pi',
    model: redact(model, key), promptSlotId: adult ? 'opentv.agent.adult' : 'opentv.agent.pi',
    messages: [], params: {}, httpStatus: response?.status ?? null, status: 'ok',
    latencyMs: 0, rawResponse: null, upstreamError: null,
  };
  let reason = '';
  let refused = false;
  let finishReason: string | undefined;
  function inspect(line: string) {
    if (!line || line === '[DONE]') return;
    let data;
    try {
      data = JSON.parse(line);
    } catch {
      if (!response?.ok) reason = 'Non-JSON upstream response';
      return;
    }
    const choice = data?.choices?.[0];
    const refusal = choice?.message?.refusal || choice?.delta?.refusal || data?.refusal;
    const error = data?.error ?? choice?.error;
    const message = refusal || error?.message || error || data?.message;
    if (typeof message === 'string') reason = message;
    if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
    refused ||= !!refusal || /content[_ -]?filter|refus(al|ed)|moderation|safety policy/i.test(
      [finishReason, error?.code, reason].join(' '));
  }
  try {
    if (!response) reason = 'Connection failed';
    else if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
      const decoder = new TextDecoder();
      let tail = '';
      for await (const bytes of response.body) {
        const lines = (tail + decoder.decode(bytes, { stream: true })).split(/\r?\n/);
        tail = lines.pop()!;
        for (const line of lines) if (line.startsWith('data:')) inspect(line.slice(5).trim());
      }
      if (tail.startsWith('data:')) inspect(tail.slice(5).trim());
    } else inspect(await response.text());
  } catch {
    reason ||= 'Upstream stream interrupted';
  }
  if (finishReason) record.rawResponse = { text: '', finishReason: redact(finishReason, key).slice(0, 64) };
  if (!response?.ok || reason || refused || finishReason === 'error') {
    record.status = refused ? 'refused' : 'error';
    record.upstreamError = { message: redact(reason || finishReason || 'Request failed', key)
      .replace(/authorization[^\r\n,}]*/gi, '[redacted]').slice(0, 400) };
  }
  record.latencyMs = Date.now() - start;
  auditStore(dir).append(record);
  if (record.upstreamError) return new AgentTurnError('openrouter_error',
    [record.model, response && 'HTTP ' + response.status, refused && 'content_filter / refusal',
      record.upstreamError.message, 'traceId ' + traceId].filter(Boolean).join(' · '));
}
