import { storyboardFailure, storyboardText } from './storyboard-diagnostic.ts';
import type { ScriptShot } from '../shared/types.ts';
import { checkPlan, shotSeconds, writingSource, type WritingSource } from './storyboard.ts';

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

type Fields = Record<string, unknown>;

function object(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const declined = /我(?:无法|不能|没法|不便|不会)[^。！？\n]*(?:分镜|请求|创作|生成|编写|提供|协助|帮你)|\bI (?:cannot|can['’]t|am unable to|won['’]t) (?:help|assist|provide|create|generate|write|comply|fulfill)/i;

function checkRefusal(value: unknown) {
  if (typeof value === 'string' && declined.test(value)) {
    throw storyboardFailure('prose_refusal', 'Storyboard request declined by the model.');
  }
  if (Array.isArray(value)) {
    for (const block of value) if (object(block) && block.type === 'refusal') checkRefusal(block);
    return;
  }
  if (!object(value)) return;
  if (value.refusal || value.refused || value.status === 'refused' || value.status === 'refusal' || value.type === 'refusal') {
    throw storyboardFailure('structured_refusal', 'Storyboard request declined by the model.');
  }
  for (const key of ['message', 'error', 'reason', 'content', 'response']) checkRefusal(value[key]);
}

function ambiguous(): never {
  throw storyboardFailure('ambiguous', 'Conflicting storyboard fields.');
}

function field(sources: Fields[], ...keys: string[]) {
  const values = sources.flatMap(source => keys.filter(key => Object.hasOwn(source, key)).map(key => source[key]));
  if (values.some(value => value !== values[0])) ambiguous();
  return values[0];
}

function storyboardOutput(raw: string, finishReason?: string) {
  storyboardText(raw);
  if (finishReason === 'content_filter' || finishReason === 'refusal') {
    throw storyboardFailure(finishReason === 'refusal' ? 'provider_refusal' : 'provider_filter', 'Storyboard request declined by the model.');
  }
  if (finishReason === 'length') throw storyboardFailure('length', 'Storyboard output reached the token limit.');
  if (!raw.trim()) throw storyboardFailure('empty', 'Storyboard response was empty.');
  const preamble = raw.split(/[[{\x60]/, 1)[0];
  checkRefusal(preamble);
  if (raw.split('\x60\x60\x60').length > 3) ambiguous();
  let value;
  try {
    value = extractJsonObject(raw);
  } catch {
    throw storyboardFailure('invalid_json', 'Storyboard response was not valid JSON.');
  }
  checkRefusal(value);
  const outer = object(value) ? value : {};
  checkRefusal(outer.storyboard);
  const nested = object(outer.storyboard) ? outer.storyboard : {};
  if ('storyboard' in outer && ('shots' in outer || 'storyboard' in nested)) ambiguous();
  const sources = [outer, nested];
  const plotPreserved = field(sources, 'plotPreserved', 'plot_preserved');
  const totalDurationSec = field(sources, 'totalDurationSec', 'total_duration_sec');
  const shots = Array.isArray(value) ? value : Array.isArray(outer.storyboard) ? outer.storyboard : nested.shots ?? outer.shots;
  if (plotPreserved === false) throw storyboardFailure('local_plot', 'The writer changed the original plot.');
  if (!Array.isArray(shots) || !shots.length) throw storyboardFailure('missing_shots', 'Storyboard is missing shots.');
  return {
    title: nested.title ?? outer.title, plotPreserved, totalDurationSec,
    shots: shots.map((item, i) => {
      if (!object(item)) throw storyboardFailure('missing_scene', 'Missing scene in shot ' + (i + 1) + '.');
      checkRefusal(item);
      if (item.plotPreserved === false || item.plot_preserved === false) {
        throw storyboardFailure('local_plot', 'The writer changed the original plot.');
      }
      const visualPrompt = field([item], 'visualPrompt', 'visual_prompt');
      const scene = [item.scene, item.description, visualPrompt, item.prompt]
        .find(value => typeof value === 'string' && value.trim());
      if (!scene) throw storyboardFailure('missing_scene', 'Missing scene in shot ' + (i + 1) + '.');
      return {
        ...item, scene, visualPrompt,
        sourceIndices: field([item], 'sourceIndices', 'source_indices'),
        sourceIndex: field([item], 'sourceIndex', 'source_index'),
        motionPrompt: field([item], 'motionPrompt', 'motion_prompt'),
        sfxPrompt: field([item], 'sfxPrompt', 'sfx_prompt'),
        storyEvent: field([item], 'storyEvent', 'story_event'),
        durationSec: field([item], 'durationSec', 'duration_sec', 'duration'),
      };
    }),
  };
}

function excerpt(brief: string, event: string, offset: number) {
  const ignored = /[\s，。！？、；：“”「」,!?;:"]|(?<!\d)\.|\.(?!\d)/g;
  const needle = event.replace(ignored, '');
  if (!needle) return;
  const exact = brief.indexOf(event, offset);
  if (exact >= 0) return { index: exact, text: event };
  const tail = brief.slice(offset);
  const positions: number[] = [];
  let from = 0;
  for (const skip of tail.matchAll(ignored)) {
    while (from < skip.index) positions.push(offset + from++);
    from++;
  }
  while (from < tail.length) positions.push(offset + from++);
  const normalized = tail.replace(ignored, '');
  const match = normalized.indexOf(needle);
  if (match < 0) return;
  const index = positions[match];
  let end = positions[match + needle.length - 1] + 1;
  if (/[。！？.!?]$/.test(event) && /[。！？.!?]/.test(brief[end] ?? '')) end++;
  return { index, text: brief.slice(index, end) };
}

export function parseShotsFromLlm(raw: string, shotName: string, input?: string | WritingSource, finishReason?: string, sensitive = false) {
  const brief = typeof input === 'string' ? input : input?.brief;
  const parsed = (brief === undefined ? extractJsonObject(raw) : storyboardOutput(raw, finishReason)) as
    | { title?: string; shots?: Array<Record<string, unknown>> }
    | Array<Record<string, unknown>>;

  const rawShots = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.shots)
      ? parsed.shots
      : [];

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
    durationSec: brief !== undefined ? shotSeconds(item, idx + 1) : Math.max(2, Math.min(12, Number(item.durationSec ?? item.duration ?? 5) || 5)),
  }));

  if (shots.length === 0) {
    throw new Error('No shots returned in director JSON');
  }

  if (sensitive && input !== undefined && brief !== undefined) {
    if (!parsed || !('plotPreserved' in parsed) || parsed.plotPreserved !== true) {
      throw storyboardFailure('missing_claim', 'Missing plotPreserved confirmation.');
    }
    const { blocks, paragraphs } = typeof input === 'string' ? writingSource(input) : input;
    let nextParagraph = 1;
    if (blocks && blocks.length !== shots.length) {
      throw storyboardFailure('local_timing', 'Storyboard timing does not match the specified plan. Regenerate or revise the timing.');
    }
    let eventOffset = 0;
    for (const [i, item] of rawShots.entries()) {
      const event = typeof item.storyEvent === 'string' ? item.storyEvent.trim() : '';
      if (paragraphs) {
        const ids = item.sourceIndices;
        const first = paragraphs[nextParagraph - 1];
        if (item.sourceIndex !== undefined || !Array.isArray(ids) || !ids.length || !first ||
            ids.some((id, j) => id !== nextParagraph + j) || ids.at(-1) > paragraphs.length ||
            (i === shots.length - 1 && ids.at(-1) !== paragraphs.length) ||
            (item.index !== undefined && item.index !== i + 1)) {
          throw storyboardFailure('local_plot', 'Check sourceIndices in shot ' + (i + 1) + '.');
        }
        nextParagraph += ids.length;
        const original = brief.slice(first.start, paragraphs[nextParagraph - 2].end);
        if (item.storyEvent != null && item.storyEvent !== original) {
          throw storyboardFailure('local_plot', 'Event does not match the original plot in shot ' + (i + 1) + '.');
        }
        const speech = [...original.matchAll(/(?:^|[:：]|说|问|答|喊|台词|对白|says?|asks?|replies|dialogue)\s*[:：,，]?\s*([“「"][^”」"\n]+[”」"])/gim)]
          .map(m => m[1]).join('\n');
        if (item.dialogue && item.dialogue !== speech) {
          throw storyboardFailure('local_dialogue', 'The writer changed the original dialogue.');
        }
        shots[i].storyEvent = original;
        shots[i].dialogue = speech || undefined;
        continue;
      }
      if (item.sourceIndices !== undefined) ambiguous();
      const block = blocks?.[i];
      if (block) {
        if (item.sourceIndex !== block.index || (item.index !== undefined && item.index !== block.index) ||
            (item.storyEvent != null && item.storyEvent !== block.storyEvent)) {
          throw storyboardFailure('local_plot', 'Check sourceIndex and original text in shot ' + block.index + '.');
        }
        if (shots[i].durationSec !== block.durationSec) {
          throw storyboardFailure('local_timing', 'Storyboard timing does not match shot ' + block.index + '.');
        }
        if (item.dialogue && item.dialogue !== block.dialogue) {
          throw storyboardFailure('local_dialogue', 'The writer changed the original dialogue.');
        }
        shots[i].storyEvent = block.storyEvent;
        shots[i].dialogue = block.dialogue;
        continue;
      }
      if (item.sourceIndex !== undefined) ambiguous();
      const match = excerpt(brief, event, eventOffset);
      if (!event) throw storyboardFailure('missing_event', 'Missing storyEvent in shot ' + (i + 1) + '.');
      if (!match) throw storyboardFailure('local_plot', 'Event does not match the original plot in shot ' + (i + 1) + '.');
      shots[i].storyEvent = match.text;
      eventOffset = match.index;
    }
    const dialogue = shots.map(s => s.dialogue ?? '').join('\n');
    let offset = 0;
    for (const match of brief.matchAll(/(?:说|问|答|喊|台词|对白|says?|asks?|replies|dialogue)\s*[:：,，]?\s*[“「"]([^”」"\n]+)[”」"]/gi)) {
      const index = dialogue.indexOf(match[1], offset);
      if (index < 0) throw storyboardFailure('local_dialogue', 'The writer changed the original dialogue.');
      offset = index + match[1].length;
    }
  }

  return {
    title: !Array.isArray(parsed) && parsed.title ? String(parsed.title) : undefined,
    shots,
    totalDurationSec: brief === undefined ? undefined : checkPlan(brief, shots, parsed),
  };
}
