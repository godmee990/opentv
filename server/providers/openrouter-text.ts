import type { DenialEvidence } from '../../shared/lora.ts';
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

function providerStatus(status: unknown) {
  if (status === 'PERMISSION_DENIED' || status === 'UNAUTHENTICATED' || status === 'RESOURCE_EXHAUSTED' || status === 'INVALID_ARGUMENT') {
    return status;
  }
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
  const status = providerStatus(error.status);
  if (status) d.providerStatus = status;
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
  d.providerCode = code(meta.provider_code) ?? code(meta.provider_error_code) ?? code(nested.code);
  d.errorType = [meta.error_type, error.error_type, error.type].find((type): type is string =>
    typeof type === 'string' && errors.has(type));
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
  showDenial?: boolean;
  signal: AbortSignal;
  top_p?: number;
  reasoning?: TextDiagnostics['parameters']['reasoning'];
  json?: boolean;
  requireParameters?: boolean;
};

const denialWords = new Set((
  'a accept acceptable accepted access account accounts action actions active additional administrator ' +
  'administrators after again against allow allowed allows an and api application apply approval approved are ' +
  'as at authentication authorised authorization authorized availability available balance be because been ' +
  'before being beta billing block blocked blocking budget but by caller calling can cannot capacity category ' +
  'check complete completion completions compliance comply configured consent contact content controls cost ' +
  'could countries country credentials credits current currently daily data declined default denied deny ' +
  'deployment deployments destination detected did disabled do does downstream due eligibility eligible enable ' +
  'enabled endpoint endpoints enforced enforcement enterprise entitlement entitlements error exceeded ' +
  'exhausted explicit explicitly external failed failure feature filter filtered filtering flagged for ' +
  'forbidden free from funds gated generation geographic globally google grant granted grants guardrail ' +
  'guardrails had harm has have higher imposed in insufficient internal into invalid is issue it lacks later ' +
  'law legal level license licensed limit limited limits local location locations managed manual maximum may ' +
  'member membership missing model models moderation monthly more must need needs new no not of on only ' +
  'openrouter operation or organization organizational our out outside owner paid payment payments pending per ' +
  'perform permission permissions permitted plan platform please policies policy preview process processed ' +
  'processing prohibited project protected provider providers provision provisioned provisioning public ' +
  'purchase pursuant quota rate reach reached reason reasons refusal refused region regional regions ' +
  'regulatory rejected request requested requesting requests require required requirements requires resource ' +
  'resources response restricted restriction restrictions returned review role route routes routing rules ' +
  'safety scope security selected service services settings so specified spending subscription support ' +
  'supported suspended temporarily temporary terms that the their these this tier to trial try unable ' +
  'unavailable under unsafe unsupported until upstream usage use user users using valid validation ' +
  'verification verified verify violates violation was we were will with within workspace you your'
).split(' '));

const denialPhrases = new RegExp('\\b(?:' + [
  /(?:(?:your|this|the) )?(?:request|prompt|input|content|provider|access|model|account)/.source +
    /(?: (?:is|was|has been|isn't|wasn't|is not|was not|not))? /.source +
    /(?:blocked|flagged|denied|rejected|restricted|refused|allowed|permitted|supported|available|prohibited|disabled|returned error)/.source +
    /(?: by (?:this|the) provider)?/.source,
  /(?:content|usage|safety|provider's|moderation) polic(?:y|ies)|(?:safety|content) filter|terms of (?:use|service)/.source,
  /(?:not|isn't|aren't) (?:supported|allowed|available|permitted)|(?:your |this )?(?:region|country|location)/.source,
  /(?:access|permission|approval) (?:to|for|requires|is required|is restricted)|(?:not|never) (?:blocked|flagged|denied|rejected)/.source,
  /(?:additional )?approval|permissions?|access|moderation|safety|guardrails?|policy|blocked|rejected|flagged|forbidden|denied/.source,
  /prohibited_content|content_policy_violation|permission_denied|blocklist|content_filter/.source,
].join('|') + ')\\b', 'g');

function denialFragments(raw: string, key: string, messages: Request['messages']) {
  const text = raw.toLowerCase().replaceAll('’', "'")
    .replace(/(?:https?:\/\/|www\.)\S+|(?<!\S)\S+@\S+|["“`][^"”`]*["”`]?|(?<!\w)'[^']*'?|<[^>]*>?|\{[\s\S]*/g, ' … ')
    .replace(/\s+/g, ' ');
  const sent = messages.map(m => m.content?.toLowerCase().replace(/[^a-z]+/g, ' ') ?? '');
  const secret = key.toLowerCase();
  let result = '';
  let end = 0;
  for (const match of text.matchAll(denialPhrases)) {
    const part = match[0];
    if (/[-/@]/.test(text[match.index - 1] ?? '') || /^[-/@]|^\.\w/.test(text.slice(match.index + part.length))) continue;
    if (part.includes(secret) || secret.includes(part) || sent.some(input => input.includes(part.replaceAll('_', ' ')))) continue;
    const gap = text.slice(end, match.index);
    const next = result + (gap.trim() ? ' … ' : gap) + (part.includes('_') ? part.toUpperCase() : part);
    if (next.length > 238) break;
    result = next;
    end = match.index + part.length;
  }
  if (result) return (result + (text.slice(end).trim() ? ' …' : '')).trim();
}

function shotDenial(raw: unknown, key: string, messages: Request['messages']) {
  if (typeof raw !== 'string' || raw.length > 240) return;
  const text = raw.replace(/^ +| +$/g, '').replace(/ +/g, ' ');
  if (!text.match(/^[A-Za-z]+(?:[.,]? [A-Za-z]+)+\.?$/) || text.toLowerCase().includes(key.toLowerCase())) return;
  const words = text.toLowerCase().replace(/[.,]/g, '').split(' ');
  if (words.some(word => !denialWords.has(word))) return;
  for (const { role, content } of messages) {
    const sent: string[] = content?.toLowerCase().match(/[a-z]+/g) ?? [];
    const compact = sent.join('');
    if (role === 'user' && words.some(word => word.length >= 4 && compact.includes(word))) return;
    const phrase = ' ' + sent.join(' ') + ' ';
    if (words.some((word, i) => i && phrase.includes(' ' + words[i - 1] + ' ' + word + ' '))) return;
  }
  return text;
}

function shotDetails(error: Record<string, unknown>, key: string, messages: Request['messages']) {
  const { flagged_input, reasons } = object(error.metadata);
  const inputs = typeof flagged_input === 'string' ? [...messages, { role: 'user' as const, content: flagged_input }] : messages;
  const upstreamMessage = shotDenial(error.message, key, inputs);
  const fragments = !upstreamMessage && typeof error.message === 'string'
    ? denialFragments(error.message, key, inputs) : undefined;
  const codes = Array.isArray(reasons) ? [...new Set(reasons.filter((r): r is string =>
    typeof r === 'string' && errors.get(r) === 'moderation'))] : [];
  const status = providerStatus(error.status) ?? providerStatus(error.type);
  const denialEvidence: DenialEvidence | undefined = fragments || codes.length || status
    ? { fragments, reasons: codes.length ? codes : undefined, status } : undefined;
  return { upstreamMessage, denialEvidence };
}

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
  let upstreamMessage: string | undefined;
  let denialEvidence: DenialEvidence | undefined;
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
          if (input.source === 'shot' && input.showDenial && response.status === 403) {
            ({ upstreamMessage, denialEvidence } = shotDetails(object(object(value).error), apiKey, messages));
          }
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
    return { diagnostics, upstreamMessage, denialEvidence };
  } finally {
    desktopTextFailure(input.source, diagnostics);
  }
}
