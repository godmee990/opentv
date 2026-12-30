import type { VisualStyle } from '../../shared/v2/visual-style.ts';
import copy from './prompt-copy.json' with { type: 'json' };

const names = copy.visualStyles;

export function styleDirection(style: VisualStyle = 'auto') {
  if (style === 'auto') return 'Preserve the exact medium and art style of the references and direction. Never default to live-action for stylized or animated references.';
  const opening = 'HIGH PRIORITY VISUAL STYLE LOCK: ' + names[style][0]
    + '. Keep this medium in every shot. Open summary (after its bracketed prefix) and detailed_description with this exact named style.';
  if (style !== 'anime_2d') return opening;
  return opening + ' Use non-photorealistic 2D Japanese anime, crisp cel-shaded linework and painterly anime backgrounds.'
    + ' STRICTLY FORBIDDEN: never write live-action, cinematic live-action, photorealistic, real-life actors or ' + copy.liveAction + '.'
    + ' In retention_analysis preserve 2D anime linework, cel shading and anime facial proportions from the character references.';
}

export function guardStyle(text: string, style: VisualStyle = 'auto', language: 'en' | 'zh' = 'en') {
  if (style === 'auto' || style === 'live_action' || style === 'vintage_film') return text;
  const replacement = names[style][language === 'zh' ? 1 : 0];
  return text.replace(/(?:cinematic\s+)?live[\s‐‑–—-]*action|(?:non[\s-]*)?photo[\s-]*real(?:istic|ism)?|real[\s-]*life\s+actors?|(?:电影级的?)?真人\s*实拍/gi, replacement);
}
