import type { AtlasTextResponse } from './atlascloud.ts';

export function chatOutput(choice: {
  message?: { content?: unknown; refusal?: string };
  finish_reason?: string;
  native_finish_reason?: string;
} | undefined) {
  const message = choice?.message;
  const blocks = Array.isArray(message?.content) ? message.content : [];
  const content = typeof message?.content === 'string' ? message.content : blocks
    .filter(block => (block?.type === 'text' || block?.type === 'output_text') && typeof block.text === 'string')
    .map(block => block.text).join('');
  const reasons = [choice?.finish_reason, choice?.native_finish_reason];
  if (message?.refusal || blocks.some(block => block?.type === 'refusal') ||
      reasons.some(reason => /^(refusal|content_filter|safety|prohibited_content|blocklist)$/i.test(reason ?? ''))) {
    return { content: '', finishReason: 'content_filter' };
  }
  const truncated = reasons.some(reason => /^(length|max_tokens|max_output_tokens)$/i.test(reason ?? ''));
  return { content, finishReason: truncated ? 'length' : choice?.finish_reason };
}

export function parseCompatibleUsage(raw: unknown): AtlasTextResponse['usage'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  const num = (v: unknown): number | undefined => {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v.trim());
      if (Number.isFinite(n) && n >= 0) return n;
    }
    return undefined;
  };
  const promptTokens = num(u.prompt_tokens) ?? num(u.input_tokens);
  const completionTokens = num(u.completion_tokens) ?? num(u.output_tokens);
  const totalTokens =
    num(u.total_tokens) ??
    (promptTokens !== undefined || completionTokens !== undefined
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : undefined);
  const costUsd = num(u.cost_usd) ?? num(u.costUsd) ?? num(u.total_cost) ?? num(u.cost);
  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined &&
    costUsd === undefined
  ) {
    return undefined;
  }
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}
