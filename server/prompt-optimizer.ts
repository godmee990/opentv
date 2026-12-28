import { resolvePromptSlot } from './v2/prompt-registry.ts';
import type { AspectRatio, NodeType } from '../shared/types.ts';

export interface OptimizePromptInput {
  prompt: string;
  nodeType: NodeType;
  mode?: string;
  aspectRatio?: AspectRatio;
  locale?: string;
  styleHints?: string[];
}

export interface OptimizePromptResult {
  optimizedPrompt: string;
  source: 'llm' | 'local';
  model?: string;
}

export interface TextGeneratorLike {
  generateText(input: {
    model?: string;
    providerId?: string;
    prompt: string;
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
  }): Promise<{
    text: string;
    model: string;
    providerId?: string;
  }>;
}

const MENTION_PATTERN = /@\[[^\]\r\n]+\]|@[^\s@，。！？、,;；:：()（）\[\]【】]+/g;

function extractMentions(text: string): string[] {
  const matches = text.match(MENTION_PATTERN) ?? [];
  return Array.from(new Set(matches));
}

function preserveMentions(original: string, optimized: string): string {
  const originalMentions = extractMentions(original);
  if (originalMentions.length === 0) return optimized;
  const missing = originalMentions.filter((m) => !optimized.includes(m));
  if (missing.length === 0) return optimized;
  return `${missing.join(' ')} ${optimized}`.trim();
}

function stripWrappingQuotes(text: string): string {
  let out = text.trim();
  // Remove markdown code fences if the model wrapped its output
  out = out.replace(/^```(?:text|markdown|prompt)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (
    (out.startsWith('"') && out.endsWith('"')) ||
    (out.startsWith('“') && out.endsWith('”')) ||
    (out.startsWith('「') && out.endsWith('」'))
  ) {
    out = out.slice(1, -1).trim();
  }
  return out;
}

function detectZh(prompt: string, locale?: string): boolean {
  if (/[\u4e00-\u9fff]/.test(prompt)) return true;
  if (locale) return locale.toLowerCase().startsWith('zh');
  return false;
}

export function buildOptimizeSystemPrompt(input: OptimizePromptInput): string {
  const isZh = detectZh(input.prompt, input.locale);
  const mode = input.mode?.toLowerCase();
  const scenario = input.nodeType === 'image' && (mode === 'image-to-image' || mode === 'upscale') ? mode
    : input.nodeType === 'video' && (mode === 'first-last-frame' || mode === 'reference-to-video') ? mode
    : input.nodeType === 'audio' && mode === 'text-to-music' ? mode
    : input.nodeType === 'audio' && (mode === 'text-to-sfx' || mode === 'text-to-sound-effects') ? 'text-to-sfx'
    : ['image', 'video', 'audio', 'script', 'director', 'stage3d'].includes(input.nodeType) ? input.nodeType : 'text';
  const extraContext: string[] = [];
  if (input.aspectRatio && (input.nodeType === 'image' || input.nodeType === 'video')) {
    extraContext.push(isZh ? `画幅比例：${input.aspectRatio}` : `Aspect ratio: ${input.aspectRatio}`);
  }
  if (input.styleHints && input.styleHints.length > 0) {
    extraContext.push(
      isZh
        ? `已选风格参考：${input.styleHints.join('、')}`
        : `Selected style hints: ${input.styleHints.join(', ')}`,
    );
  }

  return resolvePromptSlot('opentv.optimize.' + scenario + (isZh ? '.zh' : '.en'), {
    extraContext: extraContext.length ? '\n' + extraContext.join(' | ') : '',
  }).effectivePrompt;
}

export function buildFallbackOptimizedPrompt(input: OptimizePromptInput): string {
  const raw = input.prompt.trim();
  const isZh = detectZh(raw, input.locale);
  const mode = (input.mode ?? '').toLowerCase();
  const styleSuffix =
    input.styleHints && input.styleHints.length > 0
      ? isZh
        ? `，融合${input.styleHints.join('、')}视觉风格`
        : `, styled with ${input.styleHints.join(', ')}`
      : '';

  if (input.nodeType === 'image') {
    if (mode === 'upscale') {
      return isZh
        ? resolvePromptSlot('opentv.fallback.upscale.zh', { raw, styleSuffix }).effectivePrompt
        : resolvePromptSlot('opentv.fallback.upscale.en', { raw, styleSuffix }).effectivePrompt;
    }
    return isZh
      ? resolvePromptSlot('opentv.fallback.image.zh', { raw, styleSuffix }).effectivePrompt
      : resolvePromptSlot('opentv.fallback.image.en', { raw, styleSuffix }).effectivePrompt;
  }

  if (input.nodeType === 'video') {
    if (mode === 'first-last-frame') {
      return isZh
        ? resolvePromptSlot('opentv.fallback.first-last-frame.zh', { raw, styleSuffix }).effectivePrompt
        : resolvePromptSlot('opentv.fallback.first-last-frame.en', { raw, styleSuffix }).effectivePrompt;
    }
    return isZh
      ? resolvePromptSlot('opentv.fallback.video.zh', { raw, styleSuffix }).effectivePrompt
      : resolvePromptSlot('opentv.fallback.video.en', { raw, styleSuffix }).effectivePrompt;
  }

  if (input.nodeType === 'audio') {
    if (mode === 'text-to-music') {
      return isZh
        ? resolvePromptSlot('opentv.fallback.music.zh', { raw }).effectivePrompt
        : resolvePromptSlot('opentv.fallback.music.en', { raw }).effectivePrompt;
    }
    if (mode === 'text-to-sfx' || mode === 'text-to-sound-effects') {
      return isZh
        ? resolvePromptSlot('opentv.fallback.sfx.zh', { raw }).effectivePrompt
        : resolvePromptSlot('opentv.fallback.sfx.en', { raw }).effectivePrompt;
    }
    return raw;
  }

  if (input.nodeType === 'stage3d') {
    return isZh
      ? resolvePromptSlot('opentv.fallback.stage3d.zh', { raw }).effectivePrompt
      : resolvePromptSlot('opentv.fallback.stage3d.en', { raw }).effectivePrompt;
  }

  if (input.nodeType === 'script' || input.nodeType === 'director') {
    return isZh
      ? resolvePromptSlot('opentv.fallback.script.zh', { raw }).effectivePrompt
      : resolvePromptSlot('opentv.fallback.script.en', { raw }).effectivePrompt;
  }

  return isZh
    ? resolvePromptSlot('opentv.fallback.text.zh', { raw }).effectivePrompt
    : resolvePromptSlot('opentv.fallback.text.en', { raw }).effectivePrompt;
}

export async function optimizeNodePrompt(
  providers: TextGeneratorLike | null | undefined,
  input: OptimizePromptInput,
  signal?: AbortSignal,
): Promise<OptimizePromptResult> {
  const raw = input.prompt.trim();
  if (!raw) {
    return { optimizedPrompt: '', source: 'local' };
  }

  const systemPrompt = buildOptimizeSystemPrompt(input);
  const userPrompt = detectZh(raw, input.locale)
    ? resolvePromptSlot('opentv.request.optimize.zh', { raw }).effectivePrompt
    : resolvePromptSlot('opentv.request.optimize.en', { raw }).effectivePrompt;

  if (providers) {
    try {
      const res = await providers.generateText({
        prompt: userPrompt,
        systemPrompt,
        temperature: 0.7,
        maxTokens: 600,
        signal,
      });
      const cleaned = stripWrappingQuotes(res.text || '');
      if (cleaned.length > 0) {
        return {
          optimizedPrompt: preserveMentions(raw, cleaned),
          source: 'llm',
          model: res.model,
        };
      }
    } catch {
      // Fall back gracefully when no text model/provider is configured or reachable.
    }
  }

  return {
    optimizedPrompt: preserveMentions(raw, buildFallbackOptimizedPrompt(input)),
    source: 'local',
  };
}

export interface TranslatePromptInput {
  prompt: string;
  nodeType?: NodeType;
  targetLang?: 'zh' | 'en';
}

export interface TranslatePromptResult {
  translatedPrompt: string;
  source: 'llm' | 'unavailable';
  targetLang: 'zh' | 'en';
  model?: string;
}

export function resolveTranslateTargetLang(prompt: string, explicit?: 'zh' | 'en'): 'zh' | 'en' {
  if (explicit === 'zh' || explicit === 'en') return explicit;
  return /[\u4e00-\u9fff]/.test(prompt) ? 'en' : 'zh';
}

export function buildTranslateSystemPrompt(input: TranslatePromptInput): string {
  const target = resolveTranslateTargetLang(input.prompt, input.targetLang);
  return resolvePromptSlot('opentv.translate.' + target).effectivePrompt;
}

export async function translateNodePrompt(
  providers: TextGeneratorLike | null | undefined,
  input: TranslatePromptInput,
  signal?: AbortSignal,
): Promise<TranslatePromptResult> {
  const raw = input.prompt.trim();
  const targetLang = resolveTranslateTargetLang(raw, input.targetLang);
  if (!raw) {
    return { translatedPrompt: '', source: 'unavailable', targetLang };
  }

  if (providers) {
    try {
      const res = await providers.generateText({
        prompt:
          targetLang === 'en'
            ? resolvePromptSlot('opentv.request.translate.en', { raw }).effectivePrompt
            : resolvePromptSlot('opentv.request.translate.zh', { raw }).effectivePrompt,
        systemPrompt: buildTranslateSystemPrompt(input),
        temperature: 0.3,
        maxTokens: 600,
        signal,
      });
      const cleaned = stripWrappingQuotes(res.text || '');
      if (cleaned.length > 0) {
        return {
          translatedPrompt: preserveMentions(raw, cleaned),
          source: 'llm',
          targetLang,
          model: res.model,
        };
      }
    } catch {
      // Surface unavailable gracefully so the UI does not overwrite the user's draft with an identical string.
    }
  }

  return {
    translatedPrompt: raw,
    source: 'unavailable',
    targetLang,
  };
}
