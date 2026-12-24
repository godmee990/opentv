import { storyboardFailure, storyboardCause } from './storyboard-diagnostic.ts';
import type { ScriptShot } from '../shared/types.ts';
import { checkPlan, shotSeconds } from './storyboard.ts';

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    const firstBracket = candidate.indexOf('[');
    const lastBracket = candidate.lastIndexOf(']');
    if (firstBracket !== -1 && lastBracket > firstBracket) {
      return JSON.parse(candidate.slice(firstBracket, lastBracket + 1));
    }
    throw new Error('Director LLM output did not contain valid JSON');
  }
}

function storyboardOutput(raw: string, finishReason?: string) {
  if (finishReason === 'content_filter' || finishReason === 'refusal') {
    throw storyboardFailure(finishReason === 'refusal' ? 'provider_refusal' : 'provider_filter', 'Storyboard request declined by the model.');
  }
  if (finishReason === 'length') throw storyboardFailure('length', 'Storyboard output reached the token limit.');
  if (!raw.trim()) throw storyboardFailure('empty', 'Storyboard response was empty.');
  const preamble = raw.split(/[[{\x60]/, 1)[0];
  if (/我(?:无法|不能|没法|不便|不会)[^。！？\n]*(?:分镜|请求|创作|生成|编写|提供|协助|帮你)|\bI (?:cannot|can['’]t|am unable to|won['’]t) (?:help|assist|provide|create|generate|write|comply|fulfill)/i.test(preamble)) {
    throw storyboardFailure('prose_refusal', 'Storyboard request declined by the model.');
  }
  let value;
  try {
    value = extractJsonObject(raw);
  } catch {
    throw storyboardFailure('invalid_json', 'Storyboard response was not valid JSON.');
  }
  if (value && typeof value === 'object' && 'refusal' in value && value.refusal) {
    throw storyboardFailure('structured_refusal', 'Storyboard request declined by the model.');
  }
  if (value && typeof value === 'object' && 'plotPreserved' in value && value.plotPreserved === false) {
    storyboardCause('structured_refusal');
  }
  return value;
}

export function parseShotsFromLlm(raw: string, shotName: string, brief?: string, finishReason?: string, sensitive = false) {
  const parsed = (brief === undefined ? extractJsonObject(raw) : storyboardOutput(raw, finishReason)) as
    | { title?: string; shots?: Array<Record<string, unknown>> }
    | Array<Record<string, unknown>>;

  const rawShots = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.shots)
      ? parsed.shots
      : [];

  if (brief !== undefined && (!rawShots.length || rawShots.some(item =>
    ![item?.scene, item?.description, item?.visualPrompt, item?.visual_prompt, item?.prompt]
      .some(field => typeof field === 'string' && field.trim())))) {
    throw storyboardFailure('local_validation', 'Storyboard response did not contain usable shots.');
  }

  const shots: ScriptShot[] = rawShots.map((item, idx) => ({
    id: String(item.id || `shot-${idx + 1}`),
    index: Number(item.index ?? idx + 1),
    title: String(item.title || `${shotName} ${idx + 1}`),
    scene: String(item.scene || item.description || item.visualPrompt || ''),
    camera: item.camera ? String(item.camera) : undefined,
    lighting: item.lighting ? String(item.lighting) : undefined,
    characters: Array.isArray(item.characters)
      ? item.characters.map(String)
      : undefined,
    visualPrompt: String(
      item.visualPrompt || item.visual_prompt || item.scene || item.prompt || '',
    ),
    motionPrompt: item.motionPrompt
      ? String(item.motionPrompt)
      : item.motion_prompt
        ? String(item.motion_prompt)
        : undefined,
    dialogue: item.dialogue ? String(item.dialogue) : undefined,
    sfxPrompt: item.sfxPrompt
      ? String(item.sfxPrompt)
      : item.sfx_prompt
        ? String(item.sfx_prompt)
        : undefined,
    durationSec: brief !== undefined ? shotSeconds(item) : Math.max(2, Math.min(12, Number(item.durationSec ?? item.duration ?? 5) || 5)),
  }));

  if (shots.length === 0) {
    throw new Error('No shots returned in director JSON');
  }

  if (sensitive && brief !== undefined) {
    const failure = 'The writer could not confirm the original plot and dialogue. The previous story was kept.';
    if (!parsed || !('plotPreserved' in parsed) || parsed.plotPreserved !== true) throw storyboardFailure('local_plot', failure);
    let eventOffset = 0;
    for (const [i, item] of rawShots.entries()) {
      const event = typeof item.storyEvent === 'string' ? item.storyEvent.trim() : '';
      const index = brief.indexOf(event, eventOffset);
      if (!event || index < 0) throw storyboardFailure('local_plot', failure);
      shots[i].storyEvent = event;
      eventOffset = index;
    }
    const dialogue = shots.map(s => s.dialogue ?? '').join('\n');
    let offset = 0;
    for (const match of brief.matchAll(/(?:说|问|答|喊|台词|对白|says?|asks?|replies|dialogue)\s*[:：,，]?\s*[“「"]([^”」"\n]+)[”」"]/gi)) {
      const index = dialogue.indexOf(match[1], offset);
      if (index < 0) throw storyboardFailure('local_dialogue', failure);
      offset = index + match[1].length;
    }
  }

  return {
    title: !Array.isArray(parsed) && parsed.title ? String(parsed.title) : undefined,
    shots,
    totalDurationSec: brief === undefined ? undefined : checkPlan(brief, shots, parsed),
  };
}
