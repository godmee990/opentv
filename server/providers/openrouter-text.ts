import type { TextDiagnostics, TextFailure } from '../../shared/openrouter-text.ts';
import { generateByokText, type CompatibleTextOptions } from './compatible.ts';
import { openRouterUrl, unauthorized } from './openrouter.ts';

const limits = new Map<string, TextFailure>([
  ['openrouter_guardrail_budget', 'guardrailBudget'], ['openrouter_key_limit', 'keyLimit'],
  ['openrouter_workspace_budget', 'workspace'], ['openrouter_guardrail_rate_limit', 'rate'],
  ['openrouter_in_flight_budget', 'rate'], ['openrouter_new_account', 'rate'],
]);
const errors = new Map<string, TextFailure>([
  ['content_filter', 'moderation'], ['content_policy_violation', 'moderation'], ['moderation', 'moderation'],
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
  if (typeof value === 'string' && /^(?:(?:gen|req|chatcmpl)-[A-Za-z0-9_-]{4,88}|[a-f0-9-]{32,36})$/i.test(value)
    && !/sk-|bearer|token|secret|api[_-]?key/i.test(value)) return value;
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
  if (typeof data.model === 'string' && /^[\w.-]{1,64}\/[\w.:-]{1,160}$/.test(data.model)
      && !/sk-|bearer|token|secret|api[_-]?key/i.test(data.model)) d.returnedModel = data.model;
  const cost = object(data.usage).cost;
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) d.cost = cost;
  if (object(choice.message).refusal || object(choice.delta).refusal || choice.finish_reason === 'refusal') d.reason = 'refusal';
  if (choice.finish_reason === 'content_filter') d.reason ??= 'moderation';
  if (data.error == null && choice.error == null && d.http && d.http < 400) return;
  d.code = code(error.code);
  d.providerCode = code(meta.provider_code);
  if (typeof meta.error_type === 'string' && errors.has(meta.error_type)) d.errorType = meta.error_type;
  if (typeof meta.limit_source === 'string' && limits.has(meta.limit_source)) d.limitSource = meta.limit_source;
  const status = d.http && d.http >= 400 ? d.http : typeof d.code === 'number' ? d.code : d.providerCode;
  d.reason = limits.get(d.limitSource ?? '') ?? errors.get(d.errorType ?? '') ?? errors.get(String(d.code))
    ?? errors.get(String(d.providerCode));
  if (d.reason) return;
  if (status === 403) {
    if (Array.isArray(meta.reasons) && typeof meta.flagged_input === 'string') d.reason = 'moderation';
    else if (Array.isArray(meta.patterns) && meta.patterns.length) d.reason = 'guardrail';
    else d.reason = 'forbidden';
  } else if (status === 401) d.reason = unauthorized(error.message) === 'expired' ? 'expired' : 'auth';
  else if (status === 402) d.reason = 'credits';
  else if (status === 429) d.reason = 'rate';
  else if (status === 504 || status === 408) d.reason = 'timeout';
  else if (status === 400 || status === 422) d.reason = 'unsupported';
  else if (status === 404 || status === 503) d.reason = 'unavailable';
  else d.reason = typeof status === 'number' && status >= 500 ? 'server' : 'error';
}

type Request = Pick<CompatibleTextOptions, 'model' | 'messages' | 'temperature' | 'maxTokens' | 'onDelta'> & {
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
    endpoint: openRouterUrl + '/chat/completions', model,
    parameters: { stream: !!onDelta, max_tokens: maxTokens, temperature, top_p, reasoning, provider, response_format: responseFormat },
  };
  let envelope: unknown;
  try {
    signal.throwIfAborted();
    const answer = await generateByokText({
      baseUrl: openRouterUrl, apiKey, signal, redirect: 'error', stopAtDone: true, model, messages, onDelta,
      openRouter: diagnostics.parameters,
      observe: {
        headers(response) {
          diagnostics.http = response.status;
          diagnostics.requestId = id(response.headers.get('x-request-id'));
        },
        envelope(raw) {
          observe(diagnostics, raw);
          if (!onDelta) envelope = raw;
        },
      },
      httpError(status, raw) {
        if (status) observe(diagnostics, raw);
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
  }
}
