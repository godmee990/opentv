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
