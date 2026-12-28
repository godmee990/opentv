import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import { mkdir } from '../projects/project-files.ts';
import { runCommand as run } from '../child-processes.ts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as z from 'zod';
import { MAX_EPISODE_SEC } from '../../shared/adapt-timing.ts';
import { encodeReference, READER } from './episode-video.ts';
import type { OpenDesignChatMessage } from '../providers/opendesign.ts';
import { readScreenCaptions } from './caption-evidence.ts';
import type { ProviderService } from '../providers/store.ts';
import { RemakeError } from './url-ingest.ts';

export const EVIDENCE_VERSION = 3;
type Segment = { startSec: number; endSec: number };
export type Generate = (messages: OpenDesignChatMessage[], models: string[], maxTokens: number) =>
  Promise<{ data: Record<string, unknown>; modelUsed: string }>;

const segment = z.object({ startSec: z.number().finite().nonnegative(), endSec: z.number().finite().positive() });
const decision = z.object({
  action: z.enum(['inspect', 'select']),
  reason: z.string().trim().min(1).max(500),
  ranges: z.array(segment).min(1),
});

export function rangeDuration(ranges: Segment[]) {
  return ranges.reduce((sum, r) => sum + r.endSec - r.startSec, 0);
}

export function validSelection(raw: unknown, source: Segment) {
  const parsed = decision.safeParse(raw);
  if (!parsed.success) return;
  const { ranges } = parsed.data;
  let previous = source.startSec;
  for (const r of ranges) {
    if (r.startSec < previous || r.endSec > source.endSec || r.endSec - r.startSec < 1) return;
    previous = r.endSec;
  }
  if (parsed.data.action === 'select' && rangeDuration(ranges) > MAX_EPISODE_SEC + 1e-6) return;
  return parsed.data;
}

async function survey(ffmpeg: string, file: string, dir: string, span: Segment, offset: number) {
  await mkdir(dir, { recursive: true });
  const duration = span.endSec - span.startSec;
  const count = Math.max(2, Math.min(24, Math.ceil(duration * 3)));
  const step = duration / count;
  const grid = path.join(dir, 'survey.jpg');
  const cols = Math.min(6, Math.ceil(Math.sqrt(count)));
  const args = ['-nostdin', '-loglevel', 'error', '-y', '-ss', String(offset + span.startSec), '-t', String(duration), '-i', file, '-an', '-sn'];
  const size = 352;
  const side = size + ':' + size;
  const filter = 'fps=' + (1 / step) + ',scale=' + side + ':force_original_aspect_ratio=decrease,' +
    'pad=' + side + ':(ow-iw)/2:(oh-ih)/2,tile=' + cols + 'x' + Math.ceil(count / cols);
  await run(ffmpeg, [...args, '-vf', filter, '-frames:v', '1', '-q:v', '3', grid],
    { timeout: 240_000, windowsHide: true });
  const captions = await readScreenCaptions(ffmpeg, file, dir,
    Array.from({ length: Math.ceil(duration / 12) }, (_, i) => Math.min(duration, (i + 1) * 12)),
    Math.max(1, duration / 300), offset + span.startSec);
  const endTime = Math.max(span.startSec, span.endSec - 0.25);
  const last = path.join(dir, 'closing.jpg');
  const closing = await run(ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', '-ss', String(offset + endTime), '-i', file,
    '-frames:v', '1', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease', last],
    { timeout: 12000, windowsHide: true }).then(() => readFile(last, 'base64')).catch(() => undefined);
  return [
    { type: 'text' as const, text: JSON.stringify({
      sourceSeconds: span, frameSeconds: Array.from({ length: count }, (_, i) => +(span.startSec + step * (i + 0.5)).toFixed(2)),
      subtitles: captions.flat().map(([s, text]) => [+(s + span.startSec).toFixed(2), text]),
    }) },
    { type: 'image_url' as const, image_url: { url: 'data:image/jpeg;base64,' + await readFile(grid, 'base64') } },
    ...(closing ? [
      { type: 'text' as const, text: resolvePromptSlot('opentv.timeline.closing', { time: endTime.toFixed(2) }).effectivePrompt },
      { type: 'image_url' as const, image_url: { url: 'data:image/jpeg;base64,' + closing } },
    ] : []),
  ];
}

type Part = Exclude<OpenDesignChatMessage['content'], string | null>[number];
type Source = {
  file: string; scratch: string; ffmpeg: string; offset: number; duration: number; hasAudio: boolean;
  system: string; sheet: string; cols: number; times: number[]; cues: [number, string][];
};

export async function availableReader(providers: ProviderService): Promise<boolean> {
  try {
    // Use the current workspace's filtered catalog. Plan names are not a capability check.
    const models = await providers.listModels({ modality: 'text', signal: AbortSignal.timeout(12_000) });
    return models.some(m => m.id === 'opendesign:' + READER && m.available !== false);
  } catch {
    return false;
  }
}

function media(url: string): Part {
  return { type: 'image_url', image_url: { url } };
}

export function chapterWindows(duration: number) {
  const count = Math.ceil(duration / 300);
  const step = duration / count;
  return Array.from({ length: count }, (_, i) => ({
    startSec: Math.max(0, i * step - (i ? 2 : 0)),
    endSec: Math.min(duration, (i + 1) * step),
  }));
}

// Long recordings are mapped with overlapping windows on one source clock.
// Windows are evidence, never candidates to discard before the story is understood.
async function videoEvidence(src: Source, generate: Generate): Promise<Part> {
  const windows = chapterWindows(src.duration);
  const encode = (w: Segment, i: number) => encodeReference(src.ffmpeg, src.file,
    path.join(src.scratch, 'overview-' + i + '.mp4'), src.offset + w.startSec, w.endSec - w.startSec);
  if (windows.length === 1) return media(await encode(windows[0], 0));
  const notes: { window: Segment; events: unknown[] }[] = [];
  for (let i = 0; i < windows.length; i++) {
    const window = windows[i];
    const prompt = resolvePromptSlot('opentv.evidence', { startSec: window.startSec, endSec: window.endSec }).effectivePrompt;
    const { data } = await generate([{ role: 'user', content: [
      { type: 'text', text: prompt }, media(await encode(window, i)),
    ] }], [READER], 7000);
    if (!Array.isArray(data.events) || !data.events.length) throw new Error('Incomplete evidence');
    notes.push({ window, events: data.events });
  }
  return { type: 'text', text: JSON.stringify({ chronologicalEvidence: notes }) };
}

function timelineProblem(data: Record<string, unknown>, duration: number): string | undefined {
  if (!Array.isArray(data.beats) || !data.beats.length) return '没有时间轴';
  if (!Array.isArray(data.suggestions) || data.suggestions.length < 3) return '未给出三种改编方向';
  let through = 0;
  for (const beat of data.beats) {
    const start = Number(beat?.startSec);
    const end = Number(beat?.endSec);
    if (!(start >= 0 && start < end && end <= duration + 0.1 && start >= through - 0.15)) return '时间码倒序、越界或重叠';
    if (start - through > 1.1) return '有未交代的时间段，从第 ' + through + ' 秒开始';
    through = end;
  }
  if (duration - through > 1.1) return '没有覆盖片尾';
}

async function inspect(src: Source, ranges: Segment[], turn: number, video: boolean) {
  const parts: Part[] = [];
  for (const [i, range] of ranges.entries()) {
    const dir = path.join(src.scratch, 'inspect-' + turn + '-' + i);
    if (video) {
      const clip = await encodeReference(src.ffmpeg, src.file, dir + '.mp4',
        src.offset + range.startSec, range.endSec - range.startSec, true);
      parts.push({ type: 'text', text: resolvePromptSlot('opentv.timeline.inspect', { range: JSON.stringify(range) }).effectivePrompt }, media(clip));
    } else parts.push(...await survey(src.ffmpeg, src.file, dir, range, src.offset));
  }
  return parts;
}

export async function analyzeTimeline(
  src: Source, generate: Generate, fallback: string[], canRead: boolean,
) {
  const instructions = resolvePromptSlot('opentv.timeline', { system: src.system, MAX_EPISODE_SEC, duration: src.duration }).effectivePrompt;
  const common = {
    durationSec: src.duration, captions: src.cues, frameTimes: src.times, columns: src.cols,
  };
  let reviews = 0;
  async function runDirector(video: boolean) {
    const overview = video ? await videoEvidence(src, generate) : undefined;
    const messages: OpenDesignChatMessage[] = [
      { role: 'system', content: instructions },
      { role: 'user', content: [
        { type: 'text', text: JSON.stringify({
          ...common, sound: video && src.hasAudio
            ? resolvePromptSlot('opentv.timeline.audio').effectivePrompt
            : resolvePromptSlot('opentv.timeline.silent').effectivePrompt,
        }) },
        ...(overview ? [overview] : []),
        { type: 'text', text: resolvePromptSlot('opentv.timeline.frames').effectivePrompt },
        media('data:image/jpeg;base64,' + src.sheet),
      ] },
    ];
    let models = video ? [READER] : fallback;
    for (let turn = 0; turn < 3; turn++) {
      if (turn === 2) messages.push({ role: 'user', content: resolvePromptSlot('opentv.timeline.final').effectivePrompt });
      const answer = await generate(messages, models, 16384);
      const { data, modelUsed } = answer;
      const replay = data.action === 'inspect';
      const issue = replay ? '回看须在有效时间内，且不超过预算' : timelineProblem(data, src.duration);
      if (!issue) return {
        ...answer, reviewCount: reviews,
        coverageMode: video ? (overview?.type === 'text' ? 'chapters' : 'video') : 'frames',
        audioSent: video && src.hasAudio,
      } as const;
      if (turn === 2) break;
      models = [modelUsed.replace(/^opendesign:/, '')];
      messages.push({ role: 'assistant', content: JSON.stringify(data) });
      const pick = replay && validSelection(data, { startSec: 0, endSec: src.duration });
      if (pick && pick.ranges.length <= 3 && rangeDuration(pick.ranges) <= 30) {
        const detail = await inspect(src, pick.ranges, turn, video);
        reviews += pick.ranges.length;
        messages.push({ role: 'user', content: detail });
      } else {
        messages.push({ role: 'user', content: resolvePromptSlot('opentv.timeline.retry', { issue }).effectivePrompt });
      }
    }
    throw new RemakeError(422, 'INCOMPLETE_TIMELINE', '原片时间轴不完整，请重新拆解。');
  }
  let failure: 'failed' | 'timeout' | 'incomplete' | 'truncated' = 'failed';
  if (canRead) {
    try { return { ...await runDirector(true), audioFallback: undefined }; }
    catch (error) {
      // Keep only a safe reason. Provider messages can contain URLs or raw media.
      if (error instanceof RemakeError && error.code === 'INCOMPLETE_TIMELINE') failure = 'incomplete';
      else if (error instanceof Error) {
        if (error.name === 'TimeoutError' || /timed?\s*out|超时/i.test(error.message)) failure = 'timeout';
        else if (/模型输出未完成|输出被截断/.test(error.message)) failure = 'truncated';
      }
    }
  }
  // A fallback receives fresh frame-only messages, never the rejected MP4.
  return { ...await runDirector(false), audioFallback: !src.hasAudio ? 'no-track' : canRead ? failure : 'unavailable' } as const;
}
