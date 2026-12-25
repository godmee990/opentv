import { storyboardCause } from './storyboard-diagnostic.ts';
import { NodeValidationError } from '../shared/node-validation.ts';
import type { CanvasNodeData, ScriptShot } from '../shared/types.ts';
import { requireDecision, sensitiveGuidance, type CreativeWriter } from './creative-decision.ts';

export async function storyboardWriting(
  writer: CreativeWriter, treatment: CanvasNodeData['scriptTreatment'] = 'auto',
  brief: string, imageCount: number, signal?: AbortSignal,
): Promise<{ route: 'general' | 'sensitive'; guidance: string }> {
  if (treatment !== 'normal' && treatment !== 'sensitive' && treatment !== 'auto') {
    throw new NodeValidationError('Invalid storyboard treatment.');
  }
  const route = treatment === 'auto'
    ? await requireDecision(writer, brief, signal, message => new NodeValidationError(message), 'Script')
    : treatment === 'normal' ? 'general' : treatment;
  const timing = '\nPlan totalDurationSec and integer durationSec for every shot (1–15 seconds). Honor specified shot count, durations and total exactly. Otherwise allocate time by action and dialogue. The sum must equal the total. Example numbers are placeholders.';
  if (route === 'general') return { route, guidance: timing };
  const manifest = Array.from({ length: imageCount }, (_, i) => '<Picture ' + (i + 1) + '>').join(', ');
  const guidance = timing + sensitiveGuidance +
    '\nWrite final Ref2VA directions inside the existing fields. Default to Simplified Chinese for the title, shot titles, scene, camera, visualPrompt and motionPrompt. Honor explicit output language requests for the fields they apply to. Preserve JSON keys and reference labels. Available image slots in order: ' + (manifest || 'none') +
    '. Use only these labels and only known traits from the brief. Never invent attachments, filenames or voice tracks. With no references, describe continuity in words.' +
    ' Each shot MUST include a separate storyEvent field. Copy a contiguous verbatim excerpt from the original story containing the full event for that shot, including explicit relationship and consent facts, even when the camera cuts away. Do not paraphrase this field. For an open-ended idea reuse its exact premise. Use scene for non-explicit staging only. Check every event, speaker and the ending before returning JSON.' +
    ' Include top-level "plotPreserved":true only if all specified events and dialogue were preserved. Otherwise return {"plotPreserved":false,"refusal":true}.' +
    ' scene gives intent and context. visualPrompt grounds the opening pose, layout, wardrobe, lighting and framing. camera specifies lens position and movement.' +
    ' motionPrompt continues from that pose with explicit second ranges (0–1s, 1s to durationSec), timed visible beats and a concrete end pose or cutaway for the next shot.' +
    ' Keep exact spoken words and language in dialogue and allow time for delivery. For silent shots leave dialogue empty. Avoid repeating directions across fields.';
  const example = {
    title: 'Title', plotPreserved: true, totalDurationSec: 3,
    shots: [{ index: 1, title: 'Shot title', storyEvent: 'Exact excerpt from the brief', scene: 'Staging',
      camera: 'Framing and movement', visualPrompt: 'Opening frame', motionPrompt: '0–3s action', dialogue: '', durationSec: 3 }],
  };
  return { route, guidance: guidance + '\nReturn only JSON. Follow this shape, replacing all placeholders and matching the requested language, shot count and timing:\n' + JSON.stringify(example) };
}

export function shotSeconds(item: Record<string, unknown>, index?: number) {
  const value = item.durationSec ?? item.duration;
  const seconds = typeof value === 'string' ? Number(value) : value;
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > 15) {
    storyboardCause('local_timing');
    if (index) throw new NodeValidationError('Invalid durationSec in shot ' + index + '.');
    throw new NodeValidationError('Each storyboard shot needs an integer duration from 1 to 15 seconds.');
  }
  return seconds;
}

export function checkPlan(brief: string, shots: Pick<ScriptShot, 'durationSec'>[], result: unknown) {
  const sum = shots.reduce((total, shot) => total + shot.durationSec, 0);
  const declared = result && typeof result === 'object' && 'totalDurationSec' in result ? result.totalDurationSec : undefined;
  const total = brief.match(/(?:总时长|全片|合计|共计|total(?: duration)?)\s*[:：=为]?\s*(\d+)\s*(?:秒|s\b|seconds?\b)/i)
    ?? brief.match(/(\d+)\s*(?:秒(?:短片|影片|视频|微电影)|[- ]second (?:film|video)|seconds? (?:in )?total\b)/i);
  const split = brief.match(/\b\d+(?:\s*\+\s*\d+)+\s*(?:秒|s\b|seconds?\b)/i);
  const plan = split?.[0].match(/\d+/g)?.map(Number);
  const numbered = brief.matchAll(/(?:第([一二三四五六七八九十]|\d+)镜(?:头)?|shot\s*(\d+))\s*[:：=]?\s*(\d+)\s*(?:秒|s\b|seconds?\b)/gi);
  const ordinal = new Intl.NumberFormat('zh-CN-u-nu-hanidec');
  for (const [, zh, en, duration] of numbered) {
    const index = Number(en ?? zh) || (/十/.test(zh) ? 10 : shots.findIndex((_, i) => ordinal.format(i + 1) === zh) + 1);
    if (shots[index - 1]?.durationSec !== Number(duration)) {
      storyboardCause('local_timing');
      throw new NodeValidationError('Storyboard timing does not match shot ' + index + '.');
    }
  }
  if ((declared !== undefined && ((typeof declared !== 'number' && typeof declared !== 'string') || Number(declared) !== sum)) || (total && Number(total[1]) !== sum) ||
      (plan?.length && (plan.length !== shots.length || plan.some((sec, i) => shots[i].durationSec !== sec)))) {
    storyboardCause('local_timing');
    throw new NodeValidationError('Storyboard timing does not match the specified plan. Regenerate or revise the timing.');
  }
  return sum;
}
