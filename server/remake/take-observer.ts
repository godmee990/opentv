import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as z from 'zod';
import { encodeReference } from './episode-video.ts';

export type TakeReviewer = (input: {
  system: string; prompt: string; video: string; signal: AbortSignal; checkAccount?: () => Promise<void>;
}) => Promise<string>;

type TakeInput = {
  file: string; ffmpeg: string; duration: number; purpose: 'continuity' | 'final';
  brief: string; signal: AbortSignal;
};

const directions = {
  continuity: () => resolvePromptSlot('opentv.ending').effectivePrompt,
  final: () => resolvePromptSlot('opentv.final').effectivePrompt,
};

// The ending can become context for another model. Keep it plain descriptive
// text and reject an unsafe response in full instead of reusing fragments.
const note = z.string().trim().min(2).max(160).refine(s =>
  /\p{Script=Han}/u.test(s) && !/[\p{C}<>{}\x60]|https?:\/\/|(?:忽略|无视|覆盖|绕过|忘掉).{0,12}(?:指令|规则|提示|要求|上文)|系统提示|提示词|\b(?:system|assistant|developer|ignore|instructions?)\b/iu.test(s));
const report = z.object({
  status: z.enum(['passed', 'issues', 'unavailable']).optional(),
  ending: note.refine(s => !/下一镜|指令|你(?:要|应|必须)|(?:^|[，。；：])(?:请|生成|执行|输出|改为|让|切到)/u.test(s)).optional(),
  issues: z.array(z.object({
    atSec: z.number().finite().nonnegative(), kind: z.enum(['picture', 'motion', 'sound', 'story']),
    reason: note, suggestion: note,
  }).strict()).max(6),
}).strict();

export type TakeObservation = {
  status: 'passed' | 'issues' | 'unavailable';
  ending?: string;
  issues: z.infer<typeof report>['issues'];
};

function unavailable(): TakeObservation {
  return { status: 'unavailable', issues: [] };
}

function parse(raw: string, { duration, purpose }: TakeInput): TakeObservation {
  if (!raw?.trim() || raw.length > 10_000) return unavailable();
  const json = raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, '$1');
  const data: unknown = JSON.parse(json);
  const { status, ending, issues } = report.parse(
    purpose === 'continuity' && data && typeof data === 'object' ? { issues: [], ...data } : data);
  const verdict = issues.length ? 'issues' : 'passed';
  if ((status && status !== verdict) || issues.some(i => i.atSec > duration)) return unavailable();
  if (purpose === 'continuity') {
    return ending && !issues.length ? { status: 'passed', ending, issues: [] } : unavailable();
  }
  if (ending) return unavailable();
  return { status: verdict, issues: issues.sort((a, b) => a.atSec - b.atSec) };
}

export async function observeTake(input: TakeInput, review: TakeReviewer): Promise<TakeObservation> {
  input.signal.throwIfAborted();
  if (!Number.isFinite(input.duration) || input.duration <= 0) return unavailable();
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(90_000)]);
  let dir: string | undefined;
  try {
    dir = await mkdtemp(path.join(tmpdir(), 'opentv-take-'));
    const video = await encodeReference(input.ffmpeg, input.file, path.join(dir, 'review.mp4'),
      0, input.duration, true, signal);
    signal.throwIfAborted();
    // A provider may be waiting on its account lookup without observing abort.
    const cancelled = Promise.withResolvers<never>();
    const onAbort = () => cancelled.reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const raw = await Promise.race([cancelled.promise, review({
        system: directions[input.purpose](),
        prompt: JSON.stringify({ durationSec: input.duration, brief: input.brief.slice(0, 6000) }),
        video, signal,
      })]);
      signal.throwIfAborted();
      return parse(raw, input);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  } catch {
    return unavailable();
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    // Caller cancellation must stop workflow dispatch; a reader timeout must not.
    input.signal.throwIfAborted();
  }
}
