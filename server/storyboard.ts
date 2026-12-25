import { storyboardSource, type StoryboardSource } from '../shared/storyboard-source.ts';
import { storyboardCause, storyboardFailure, storyboardRoute } from './storyboard-diagnostic.ts';
import { NodeValidationError } from '../shared/node-validation.ts';
import type { CanvasNodeData, ScriptShot } from '../shared/types.ts';
import { requireDecision, sensitiveGuidance, type CreativeWriter } from './creative-decision.ts';

export async function storyboardWriting(
  writer: CreativeWriter, treatment: CanvasNodeData['scriptTreatment'] = 'auto',
  brief: string, imageCount: number, signal?: AbortSignal, original = brief,
): Promise<{ route: 'general' | 'sensitive'; guidance: string; source: StoryboardSource }> {
  if (treatment !== 'normal' && treatment !== 'sensitive' && treatment !== 'auto') {
    throw new NodeValidationError('Invalid storyboard treatment.');
  }
  const route = treatment === 'auto'
    ? await requireDecision(writer, brief, signal, message => new NodeValidationError(message), 'Script')
    : treatment === 'normal' ? 'general' : treatment;
  signal?.throwIfAborted();
  storyboardRoute(route);
  const timing = '\nPlan totalDurationSec and integer durationSec for every shot (1–15 seconds). Honor specified shot count, durations and total exactly. Otherwise allocate time by action and dialogue. The sum must equal the total. Example numbers are placeholders.';
  if (route === 'general') return { route, guidance: timing, source: { brief } };
  const source = storyboardSource(original);
  if (!source) throw storyboardFailure('local_timing', 'Check the numbered scene headings and durations.');
  const { blocks } = source;
  if (blocks) checkPlan(original, blocks, {});
  const manifest = Array.from({ length: imageCount }, (_, i) => '<Picture ' + (i + 1) + '>').join(', ');
  const guidance = timing + sensitiveGuidance +
    '\nWrite final Ref2VA directions inside the existing fields. Default to Simplified Chinese for the title, shot titles, scene, camera, visualPrompt and motionPrompt. Honor explicit output language requests for the fields they apply to. Preserve JSON keys and reference labels. Available image slots in order: ' + (manifest || 'none') +
    '. Use only these labels and only known traits from the brief. Never invent attachments, filenames or voice tracks. With no references, describe continuity in words.' +
    (blocks
      ? ' Stage each numbered scene once in order. Return sourceIndex equal to the scene number. The application supplies storyEvent and dialogue from the original. Omit both fields. Do not retell or alter events or add speech.'
      : ' Each shot MUST include a separate storyEvent field. Copy a contiguous verbatim excerpt including the full event. For an open-ended idea reuse its exact premise. Keep exact spoken words in dialogue.') +
    ' Use scene for non-explicit staging only. Check every event, speaker and the ending before returning JSON.' +
    ' Include top-level "plotPreserved":true only if all specified events and dialogue were preserved. Otherwise return {"plotPreserved":false,"refusal":true}.' +
    ' scene gives intent and context. visualPrompt grounds the opening pose, layout, wardrobe, lighting and framing. camera specifies lens position and movement.' +
    ' motionPrompt continues from that pose with explicit second ranges (0–1s, 1s to durationSec), timed visible beats and a concrete end pose or cutaway for the next shot.' +
    ' Allow time for delivery of each original line. Avoid repeating directions across fields.';
  const example = {
    title: 'Title', plotPreserved: true, totalDurationSec: blocks?.reduce((sum, b) => sum + b.durationSec, 0) ?? 3,
    shots: (blocks ?? [{ index: 1, durationSec: 3 }]).map(({ index, durationSec }) => ({
      ...(blocks ? { sourceIndex: index } : { index, storyEvent: 'Exact excerpt from the brief', dialogue: '' }),
      title: 'Shot title', scene: 'Staging', camera: 'Framing and movement',
      visualPrompt: 'Opening frame', motionPrompt: '0–' + durationSec + 's action', durationSec,
    })),
  };
  return { route, source, guidance: guidance + '\nReturn only JSON. Follow this shape, replacing all placeholders and matching the requested language, shot count and timing:\n' + JSON.stringify(example) };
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
