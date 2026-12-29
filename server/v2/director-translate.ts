import type { DirectorSession } from '../../shared/v2/director-studio.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter } from './llm-gateway.ts';
import { resolvePromptSlot } from './prompt-registry.ts';
import { settingsStore } from './settings.ts';

const promptSlotId = 'v2.ref2va.translate_bilingual';
const structure = /^\w+:\s*$|\[reference generation[^\]]*\]|<(?:Picture|Subject|Video|Audio) \d+>/gm;

export function predominantlyChinese(text: string) {
  const prose = text.replace(structure, '');
  return (prose.match(/\p{Script=Han}/gu)?.length ?? 0) > (prose.match(/[a-z]+/gi)?.length ?? 0);
}

export async function translateScript(dir: string, send: typeof fetch, session: DirectorSession,
  source: string, target: 'English' | 'Simplified Chinese') {
  const config = settingsStore(dir).read().openrouter;
  const sequence = session.mode === 'sequence';
  const result = await callOpenRouter(config, auditStore(dir), {
    entryPoint: 'director.ref2va_translate', promptSlotId,
    model: (!sequence && session.model) || config.sensitiveModel || config.defaultModel,
    params: { temperature: 0.1, maxTokens: sequence ? 4096 : 8192 },
    messages: [{ role: 'system', text: resolvePromptSlot(promptSlotId, {}, dir).effectivePrompt },
      { role: 'user', text: 'Translate into ' + target + ':\n' + source }],
  }, send);
  const { traceId, status, upstreamError } = result;
  if (sequence && result.rawResponse?.finishReason === 'length') {
    return { traceId, status: 'error', upstreamError: { message: 'Translation truncated' }, text: '' };
  }
  const text = result.rawResponse?.text.trim() ?? '';
  const tokens = (value: string) => value.match(structure)?.map(token => token.trim()).join('|');
  if (status === 'ok' && (tokens(text) !== tokens(source) || predominantlyChinese(text) !== (target === 'Simplified Chinese'))) {
    return { traceId, status: 'error', upstreamError: { message: 'Invalid translation language or Ref2VA structure' }, text: '' };
  }
  return { traceId, status, upstreamError, text };
}
