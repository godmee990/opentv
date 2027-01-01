import decision from './content-decision.json' with { type: 'json' };
import type { LlmCallRecord } from '../../shared/v2/types.ts';
import { auditStore } from '../v2/llm-audit-store.ts';
import { callOpenRouter } from '../v2/llm-gateway.ts';
import { promptDirectory } from '../v2/prompt-registry.ts';
import { settingsStore } from '../v2/settings.ts';

const blocked = /safety|moderation|policy|prohibited|blocked|blocklist|content[_ -]?filter|违规|拦截|敏感内容/i;
const refusal = /(?:cannot|can['’]t|unable to)\s+(?:assist|fulfill|help|provide|generate|comply)|against safety|violates|(?:无法|不能)(?:处理|生成|提供|协助)|违反安全|敏感内容|色情内容/i;

function isAdult({ httpStatus, status, rawResponse, upstreamError }: LlmCallRecord) {
  if (httpStatus === 403 || status === 'refused') return true;
  if (status === 'error') {
    return httpStatus !== null && [200, 400, 422, 451].includes(httpStatus) &&
      blocked.test([upstreamError?.message, upstreamError?.rawBodyExcerpt].join(' '));
  }
  const text = rawResponse?.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '') ?? '';
  try {
    const parsed = JSON.parse(text);
    if (parsed?.rating === 'adult' || parsed?.rating === 'normal') return parsed.rating === 'adult';
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (refusal.test(text)) return true;
  return /^(?:(?:rating|classification)\s*[:：]\s*|(?:this (?:request |script )?is (?:an? )?)|(?:该请求|该剧本)?属于)?(?:adult\b|nsfw\b|成人向)/i.test(text);
}

export async function decideContentRating(content: string, signal?: AbortSignal, send: typeof fetch = fetch,
  dir = promptDirectory()): Promise<'normal' | 'adult'> {
  signal?.throwIfAborted();
  if (!dir) return 'normal';
  const router = settingsStore(dir).read().openrouter;
  const record = await callOpenRouter({ ...router, timeoutMs: 12_000, maxRetries: 0 }, auditStore(dir), {
    entryPoint: 'agent.content_decision', promptSlotId: null,
    model: /gemini/i.test(router.defaultModel) ? router.defaultModel : 'google/gemini-3.5-flash',
    params: { temperature: 0, maxTokens: 120, responseFormat: { type: 'json_object' } },
    messages: [{ role: 'system', text: decision.instruction }, { role: 'user', text: content }],
  }, (url, init) => send(url, { ...init, signal: signal && init?.signal ? AbortSignal.any([signal, init.signal]) : init?.signal }));
  signal?.throwIfAborted();
  return isAdult(record) ? 'adult' : 'normal';
}
