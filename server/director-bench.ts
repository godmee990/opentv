import * as z from 'zod';
import { suggestionModel } from '../shared/lora.ts';
import { sensitiveWriter } from '../shared/treatment.ts';
import type { ProviderService } from './providers/store.ts';
import { h3Settings, shotName, writerMessages } from './director-center.ts';
import { storyboardWriting } from './storyboard.ts';
import { parseShotsFromLlm } from './storyboard-parser.ts';
import { openRouterTextModels, openRouterUrl } from './model-lab.ts';
import { openRouterText } from './providers/openrouter-text.ts';

const input = z.strictObject({
  writer: z.enum(['director', 'script']), treatment: z.enum(['normal', 'sensitive']),
  story: z.string().max(6000).trim().min(1).refine(text => !text.includes('\0')),
  model: z.enum([suggestionModel, sensitiveWriter.model]),
});
const response = z.object({
  model: z.string(), error: z.nullish(z.never()),
  choices: z.array(z.object({ finish_reason: z.string(), error: z.nullish(z.never()),
    message: z.object({ content: z.string(), refusal: z.nullish(z.never()) }) })).length(1),
});

export async function bench(root: string, providers: Pick<ProviderService, 'getAgentProviderApiKey'>,
  body: unknown, generate: boolean, signal: AbortSignal) {
  const args = input.safeParse(body).data;
  if (!args) return { error: 'invalid' };
  const { model, treatment, writer, story } = args;
  const writing = await storyboardWriting({}, treatment, story, 0, signal);
  const { systemPrompt, prompt } = writerMessages(root, writer === 'director', writing);
  const preview = { systemPrompt, prompt, model, sections: h3Settings(root).profiles[treatment] };
  if (!generate) return preview;
  let apiKey;
  try {
    apiKey = await providers.getAgentProviderApiKey({
      id: 'openrouter', kind: 'openai-compatible', baseUrl: openRouterUrl,
    });
  } catch {
    return { error: 'configure' };
  }
  if (!apiKey) return { error: 'configure' };
  const selected = (await openRouterTextModels(signal, true)).find(row => row.id === model);
  if (!selected) return { error: 'unsupported' };
  const { envelope, diagnostics } = await openRouterText({
    source: 'lab', apiKey, signal, model, json: true, maxTokens: 8192,
    messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
  });
  if (diagnostics.reason) {
    if (['refusal', 'moderation', 'guardrail'].includes(diagnostics.reason)) return { error: 'refused' };
    if (['auth', 'expired'].includes(diagnostics.reason)) return { error: 'configure' };
    return { error: diagnostics.reason === 'timeout' ? 'timeout' : 'network' };
  }
  const parsed = response.safeParse(envelope).data;
  if (!parsed || (parsed.model !== model && parsed.model !== selected.canonical)) return { error: 'invalid' };
  const { message, finish_reason } = parsed.choices[0];
  if (message.content.includes(apiKey) && apiKey.length >= 12) return { error: 'invalid' };
  try {
    const result = parseShotsFromLlm(message.content, shotName, writing.source, finish_reason, treatment === 'sensitive');
    return { ...preview, result, model: parsed.model };
  } catch (error) {
    return { error: error instanceof Error && 'storyboardCause' in error &&
      ['provider_filter', 'provider_refusal', 'prose_refusal', 'structured_refusal'].includes(String(error.storyboardCause)) ? 'refused' : 'invalid' };
  }
}
