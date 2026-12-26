import type { TextDiagnostics, TextFailure } from '../../shared/openrouter-text.ts';
import { desktopTextFailure } from '../desktop-diagnostics.ts';
import { readErrorEnvelope } from './error-body.ts';
import { generateByokText, type CompatibleTextOptions } from './compatible.ts';
import { openRouterUrl, unauthorized } from './openrouter.ts';

const limits = new Map<string, TextFailure>([
  ['openrouter_guardrail_budget', 'guardrailBudget'], ['openrouter_key_limit', 'keyLimit'],
  ['openrouter_workspace_budget', 'workspace'], ['openrouter_guardrail_rate_limit', 'rate'],
  ['openrouter_in_flight_budget', 'rate'], ['openrouter_new_account', 'rate'],
]);
const errors = new Map<string, TextFailure>([
  ['content_filter', 'moderation'], ['content_policy_violation', 'moderation'], ['moderation', 'moderation'],
  ['SAFETY', 'moderation'], ['PROHIBITED_CONTENT', 'moderation'], ['BLOCKLIST', 'moderation'], ['SPII', 'moderation'],
  ['refusal', 'refusal'], ['guardrail', 'guardrail'], ['guardrail_violation', 'guardrail'],
  ['permission_denied', 'permission'], ['rate_limit_exceeded', 'rate'], ['server', 'server'],
  ['authentication_error', 'auth'], ['invalid_request_error', 'unsupported'], ['timeout', 'timeout'],
]);
const providers = new Set(['Google', 'Google AI Studio', 'Google Vertex', 'Google Vertex AI', 'OpenAI', 'Anthropic',
  'Amazon Bedrock', 'Azure', 'DeepSeek', 'Mistral', 'xAI', 'OpenRouter', 'Groq', 'Moonshot AI', 'Alibaba', 'Together']);

function object(value: unknown) {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function code(value: unknown) {
  if (typeof value === 'string' && errors.has(value)) return value;
  if ((typeof value === 'number' || typeof value === 'string') && /^[1-5]\d\d$/.test(String(value))) return Number(value);
}

function id(value: unknown) {
  if (typeof value !== 'string' || /sk-|bearer|token|secret|api[_-]?key/i.test(value)) return;
  if (/^(?:gen-\d{9,13}-[a-z\d]{6,64}|req-[a-f\d]{6,64}|[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(value)) return value;
}

function providerError(d: TextDiagnostics, raw: unknown) {
  if (typeof raw === 'string') {
    if (raw.length > 65536) {
      d.rawKind = 'oversize';
      return {};
    }
    if (!raw.trimStart().startsWith('{')) {
      d.rawKind = 'text';
      return { code: errors.has(raw) ? raw : undefined, message: raw };
    }
    try {
      raw = JSON.parse(raw);
    } catch {
      d.rawKind = 'invalid';
      return {};
    }
  }
  if (!raw || typeof raw !== 'object') return {};
  d.rawKind = 'json';
  const data = object(raw);
  const error = object(data.error);
  const candidate = object(Array.isArray(data.candidates) && data.candidates[0]);
  const block = object(data.promptFeedback).blockReason ?? candidate.finishReason ?? error.blockReason ?? data.blockReason;
  if (block === 'SAFETY' || block === 'BLOCKLIST' || block === 'PROHIBITED_CONTENT' || block === 'SPII') d.blockReason = block;
  const status = error.status;
  if (status === 'PERMISSION_DENIED' || status === 'UNAUTHENTICATED' || status === 'RESOURCE_EXHAUSTED' || status === 'INVALID_ARGUMENT') {
    d.providerStatus = status;
  }
  return error;
}

function denial(message: unknown): TextFailure | undefined {
  switch (message) {
    case 'This request was blocked by a safety filter':
    case 'This request was blocked by a safety filter.': return 'moderation';
    case 'User location is not supported for the API use.':
    case 'This model is not available in your region.': return 'region';
    case 'Request blocked: prompt injection patterns detected': return 'guardrail';
  }
}

function observe(d: TextDiagnostics, raw: unknown) {
  const data = object(raw);
  const choice = object(Array.isArray(data.choices) && data.choices[0]);
  const error = object(data.error ?? choice.error);
  const meta = object(error.metadata);
  const provider = meta.provider_name ?? data.provider;
  if (typeof provider === 'string' && providers.has(provider)) d.provider = provider;
  d.generationId ??= id(data.id) ?? id(meta.generation_id);
  d.requestId ??= id(data.request_id) ?? id(meta.request_id);
  const success = data.error == null && choice.error == null && d.http && d.http < 400;
  if (success && typeof data.model === 'string' && /^[\w.-]{1,64}\/[\w.:-]{1,160}$/.test(data.model)
      && !/sk-|bearer|token|secret|api[_-]?key/i.test(data.model)) d.returnedModel = data.model;
  const cost = object(data.usage).cost;
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) d.cost = cost;
  if (object(choice.message).refusal || object(choice.delta).refusal || choice.finish_reason === 'refusal') d.reason = 'refusal';
  if (choice.finish_reason === 'content_filter') d.reason ??= 'moderation';
  if (success) return;
  d.code = code(error.code);
  if (data.error != null || choice.error != null) d.hasMessage = typeof error.message === 'string' && !!error.message.trim();
  const nested = providerError(d, meta.raw);
  d.providerCode = code(meta.provider_code) ?? code(nested.code);
  if (typeof meta.error_type === 'string' && errors.has(meta.error_type)) d.errorType = meta.error_type;
  if (typeof meta.limit_source === 'string' && limits.has(meta.limit_source)) d.limitSource = meta.limit_source;
  const status = d.http && d.http >= 400 ? d.http : typeof d.code === 'number' ? d.code : d.providerCode;
  const pipeline = object(data.openrouter_metadata).pipeline;
  if (status === 403 && Array.isArray(pipeline) && pipeline.some(stage =>
    object(stage).type === 'guardrail' && object(object(stage).data).action === 'blocked')) {
    d.guardrailBlocked = true;
    d.reason = 'guardrail';
    return;
  }
  d.reason = limits.get(d.limitSource ?? '') ?? errors.get(d.errorType ?? '') ?? errors.get(String(d.code))
    ?? errors.get(String(d.providerCode));
  if (d.reason && !(status === 403 && d.reason === 'permission')) return;
  if (status === 403) {
    const flagged = Array.isArray(meta.reasons) && meta.reasons.some(r => typeof r === 'string' && r);
    if (d.blockReason || (flagged && typeof meta.flagged_input === 'string')) d.reason = 'moderation';
    else if (Array.isArray(meta.patterns) && meta.patterns.some(p => typeof p === 'string' && p)) d.reason = 'guardrail';
    else d.reason = denial(error.message) ?? denial(nested.message) ?? denial(raw)
      ?? errors.get(String(d.providerCode)) ?? d.reason ?? (d.providerStatus === 'PERMISSION_DENIED' ? 'permission' : 'forbidden');
  } else if (status === 401) d.reason = unauthorized(error.message) === 'expired' ? 'expired' : 'auth';
  else if (status === 402) d.reason = 'credits';
  else if (status === 429) d.reason = 'rate';
  else if (status === 504 || status === 408) d.reason = 'timeout';
  else if (status === 400 || status === 422) d.reason = 'unsupported';
  else if (status === 404 || status === 503) d.reason = 'unavailable';
  else d.reason = typeof status === 'number' && status >= 500 ? 'server' : 'error';
}

type Request = Pick<CompatibleTextOptions, 'model' | 'messages' | 'temperature' | 'maxTokens' | 'onDelta'> & {
  source: 'lab' | 'shot' | 'draft';
  apiKey: string;
  signal: AbortSignal;
  top_p?: number;
  reasoning?: TextDiagnostics['parameters']['reasoning'];
  json?: boolean;
  requireParameters?: boolean;
};

export async function openRouterText(input: Request) {
  const { model, messages, apiKey, signal, onDelta, temperature, maxTokens, top_p, reasoning } = input;
  const provider: TextDiagnostics['parameters']['provider'] = { allow_fallbacks: false };
  if (input.requireParameters) provider.require_parameters = true;
  const responseFormat = input.json ? { type: 'json_object' } as const : undefined;
  const diagnostics: TextDiagnostics = {
    at: new Date().toISOString(), endpoint: openRouterUrl + '/chat/completions', model,
    parameters: { stream: !!onDelta, max_tokens: maxTokens, temperature, top_p, reasoning, provider, response_format: responseFormat },
  };
  let envelope: unknown;
  try {
    signal.throwIfAborted();
    const answer = await generateByokText({
      baseUrl: openRouterUrl, apiKey, signal, redirect: 'error', stopAtDone: true, model, messages, onDelta,
      headers: { 'X-OpenRouter-Experimental-Metadata': 'enabled' },
      openRouter: diagnostics.parameters,
      observe: {
        headers(response) {
          diagnostics.http = response.status;
          diagnostics.requestId = id(response.headers.get('x-request-id')) ?? id(response.headers.get('x-openrouter-request-id'));
          const ray = response.headers.get('cf-ray');
          if (ray && /^[a-f0-9]{16}(?:-[A-Z]{3})?$/.test(ray)) diagnostics.ray = ray;
        },
        async failure(response) {
          const { kind, value } = await readErrorEnvelope(response);
          diagnostics.phase = 'http';
          diagnostics.bodyKind = kind;
          observe(diagnostics, value);
          return new Error('OpenRouter error');
        },
        envelope(raw, phase) {
          observe(diagnostics, raw);
          if (diagnostics.reason) {
            diagnostics.phase = phase;
            diagnostics.bodyKind = 'json';
          }
          if (!onDelta) envelope = raw;
        },
      },
      httpError() {
        return new Error('OpenRouter error');
      },
    });
    signal.throwIfAborted();
    if (answer.finishReason === 'content_filter') diagnostics.reason ??= 'moderation';
    return { diagnostics, answer, envelope };
  } catch (cause) {
    if (signal.aborted) diagnostics.reason = signal.reason?.name === 'TimeoutError' ? 'timeout' : 'stopped';
    else if (cause instanceof Error && cause.name === 'TimeoutError') diagnostics.reason = 'timeout';
    diagnostics.reason ??= cause instanceof SyntaxError
      ? 'invalid' : 'network';
    return { diagnostics };
  } finally {
    desktopTextFailure(input.source, diagnostics);
  }
}
