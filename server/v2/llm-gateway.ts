import { randomUUID } from 'node:crypto';
import type { LlmCall, LlmCallRecord, V2Settings } from '../../shared/v2/types.ts';
import type { auditStore } from './llm-audit-store.ts';

type Router = V2Settings['openrouter'];

export function redact(value: string, key: string) {
  return (key ? value.replaceAll(key, '[redacted]') : value)
    .replace(/data:[^\s,"']*,[^\s"']+/gi, '[data omitted]')
    .replace(/\bBearer\s+[^\s"',]+|\bsk-[\w-]+/gi, '[redacted]')
    .replace(/((?:api[_-]?key|password|secret|token|authorization)["']?\s*[:=]\s*["']?)[^\s"',&}]+/gi, '$1[redacted]');
}

function sanitize(record: LlmCallRecord, key: string): LlmCallRecord {
  return JSON.parse(JSON.stringify(record, (name, value) => {
    if (/^(?:api[_-]?key|authorization|password|secret|access[_-]?token|token|cookie)$/i.test(name)) return '[redacted]';
    return typeof value === 'string' ? redact(value, key) : value;
  }));
}

export async function callOpenRouter(config: Router, audit: ReturnType<typeof auditStore>, call: LlmCall,
  send: typeof fetch = fetch, media: string[] = []): Promise<LlmCallRecord> {
  const start = performance.now();
  const record: LlmCallRecord = {
    ...call, traceId: randomUUID(), timestamp: new Date().toISOString(), provider: 'openrouter',
    status: 'error', rawResponse: null, httpStatus: null, latencyMs: 0, upstreamError: null,
  };
  const { temperature, maxTokens, topP, responseFormat, extra } = call.params;
  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    record.httpStatus = null;
    record.rawResponse = null;
    record.upstreamError = null;
    if (!config.apiKey) {
      record.upstreamError = { message: 'OpenRouter API key is missing' };
      break;
    }
    const signal = AbortSignal.timeout(config.timeoutMs);
    try {
      const response = await send(config.baseUrl + '/chat/completions', {
        method: 'POST', redirect: 'error', signal,
        headers: { Authorization: 'Bearer ' + config.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...extra, model: call.model, temperature, max_tokens: maxTokens, top_p: topP,
          response_format: responseFormat, stream: false,
          messages: call.messages.map(({ role, text, attachments }) => ({
            role, content: attachments && media.length ? [
              { type: 'text', text },
              ...attachments.flatMap(({ kind, refTag }, i) => [
                { type: 'text', text: refTag + ':' },
                kind === 'image' ? { type: 'image_url', image_url: { url: media[i] } }
                  : { type: 'video_url', video_url: { url: media[i] } },
              ]),
            ] : text,
          })),
        }),
      });
      record.httpStatus = response.status;
      const body = await response.text();
      const data = await new Response(body).json().catch(() => ({ error: { message: 'Non-JSON upstream response' } }));
      const choice = data?.choices?.[0];
      const error = data?.error ?? choice?.error;
      const text = choice?.message?.content ?? choice?.message?.refusal;
      const refused = !!choice?.message?.refusal || /^(content_filter|refusal|safety|prohibited_content|blocklist|image_safety)$/i.test(choice?.finish_reason);
      if (choice?.finish_reason === 'error') {
        record.rawResponse = {
          text: typeof text === 'string' ? text : '', finishReason: 'error', usage: data.usage, modelReturned: data.model,
        };
        record.upstreamError = {
          code: 'stream_error', message: 'Upstream stream interrupted (finishReason: error)',
          rawBodyExcerpt: redact(body, config.apiKey).slice(0, 4096),
        };
        continue;
      }
      if (!response.ok || error || (!refused && (typeof text !== 'string' || !text.trim()))) {
        record.upstreamError = {
          code: String(error?.code ?? response.status),
          message: String(error?.message ?? (response.ok ? 'Invalid completion' : response.statusText || 'HTTP error')),
          rawBodyExcerpt: redact(body, config.apiKey).slice(0, 4096),
        };
        if (response.status === 429 || response.status >= 500) continue;
        break;
      }
      record.status = refused ? 'refused' : 'ok';
      if (refused) record.upstreamError = { code: 'refused', message: choice.message?.refusal || 'Completion refused' };
      record.rawResponse = {
        text: text || choice.message?.refusal || '', finishReason: choice.finish_reason,
        usage: data.usage, modelReturned: data.model,
      };
      break;
    } catch (error) {
      record.upstreamError = signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
        ? { code: 'timeout', message: 'OpenRouter request timed out' }
        : { code: 'network', message: error instanceof Error ? error.message : 'OpenRouter request failed' };
    }
  }
  record.latencyMs = Math.round(performance.now() - start);
  const safe = sanitize(record, config.apiKey);
  audit.append(safe);
  return safe;
}

export async function routerModels(config: Router, send: typeof fetch = fetch) {
  const response = await send(config.baseUrl + '/models', {
    redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs),
    headers: config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {},
  });
  if (!response.ok) throw new Error('Model list unavailable');
  const { data } = await response.json();
  return data.map((model: { id: string }) => redact(model.id, config.apiKey));
}
