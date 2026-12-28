import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import * as z from 'zod';
import { MAX_EPISODE_SEC, runtimeSec } from '../../shared/adapt-timing.ts';
import { dialogueText, lineProblem, speechUnits, type SceneLine } from '../../shared/scene-dialogue.ts';
import { loadCreativeSopBundle } from './creative-sop.ts';
import { sceneWritingDirection } from './scene-writing.ts';

export function scenePrompt(times: number[], ratio: string) {
  const sop = loadCreativeSopBundle();
  return resolvePromptSlot('opentv.scene', { screenwritingSop: sop.screenwritingSop, directorSop: sop.directorSop, writing: sceneWritingDirection(Math.max(...times)), times: times.join('/'), ratio }).effectivePrompt;
}

const name = z.string().trim().min(1).max(256);
const text = z.string().trim().min(1).max(8000);
const schema = z.object({
  adaptedTitle: name, logline: text,
  characters: z.array(z.object({ id: name, name, visualPrompt: text }).passthrough()).min(1).max(6),
  scenes: z.array(z.object({ id: name, name, visualPrompt: text }).passthrough()).min(1).max(4),
  shots: z.array(z.object({
    takeId: name.optional(), handoff: z.enum(['continue', 'reverse', 'reset']).optional(), timeJump: z.boolean().optional(),
    title: name, sceneId: name, characterIds: z.array(name).min(1), durationSec: z.number().int().positive(),
    camera: name, visualPrompt: text, motionPrompt: text,
    lines: z.array(z.object({ speakerName: name, text, startSec: z.number(), endSec: z.number() })).max(60),
  })).min(1),
});

// Timed exchanges have an actual speech window for every line. Use the same
// feasibility check in the writer and the director instead of estimating twice.
export function sceneDialogueProblem(lines: SceneLine[], durationSec: number) {
  const issue = lineProblem(lines, durationSec);
  if (issue) return issue;
  for (const [j, l] of lines.entries()) {
    if (speechUnits(l.text) > 6 * (l.endSec - l.startSec) + 1) return '第' + (j + 1) + '句台词过长，请缩短或延长发声时间。';
  }
}

export function parseScenes(data: unknown, times: number[]) {
  const checked = schema.safeParse(data);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    return { error: issue.path.join('.') + ' 字段不符合要求，请检查格式及人物和场景数量。' };
  }
  const { shots, characters, scenes } = checked.data;
  if (runtimeSec(shots) > MAX_EPISODE_SEC) return { error: '单集时长超过上限，请精简动作和对白后重排。' };
  if (new Set(characters.map(c => c.id)).size !== characters.length ||
      new Set(scenes.map(s => s.id)).size !== scenes.length) return { error: '角色或场景编号重复。' };
  for (const [i, shot] of shots.entries()) {
    const at = '第' + (i + 1) + '段';
    if (!shot.takeId && !times.includes(shot.durationSec)) return { error: at + '时长与模型不匹配。' };
    if (!scenes.some(s => s.id === shot.sceneId) || shot.characterIds.some(id => !characters.some(c => c.id === id))) {
      return { error: at + '的人物或场景编号缺失。' };
    }
    const issue = sceneDialogueProblem(shot.lines, shot.durationSec);
    if (issue) return { error: at + issue };
  }
  const grouped = groupSceneTakes(shots, times);
  for (const [i, take] of grouped.entries()) {
    if (!times.includes(take.durationSec)) {
      return { error: '第' + (i + 1) + '个拍摄组共' + take.durationSec + '秒，请重新分组，每组仅可选' + times.join('/') + '秒。' };
    }
    if (take.motionPrompt.length > 8000 || take.lines.length > 60) {
      return { error: '第' + (i + 1) + '个拍摄组内容过长，请精简调度或分组独立拍。' };
    }
  }
  return { value: { ...checked.data, shots: grouped.map(s => ({ ...s, dialogue: dialogueText(s.lines) })) } };
}

type Take = z.infer<typeof schema>['shots'][number];

// A camera cut does not require another render. Keep each piece's action
// clock local, but all speech and subtitle cues on one take-relative clock.
function groupSceneTakes(shots: Take[], times: number[]): Take[] {
  const out: Take[] = [];
  // Keep old, wholly unmarked drafts compatible. Once a director has made
  // any grouping decision, absence of a group never implies permission to join.
  const legacy = shots.every(s => !s.takeId && !s.handoff);
  for (let i = 0; i < shots.length;) {
    const first = shots[i];
    if (!i || first.timeJump || first.sceneId !== shots[i - 1].sceneId) first.handoff = 'reset';
    let seconds = first.durationSec;
    let end = i + 1;
    const ids = new Set(first.characterIds);
    const talent = new Set(first.lines.map(l => l.speakerName));
    for (let j = end; j < shots.length; j++) {
      const next = shots[j];
      if (next.timeJump || next.handoff === 'reset' || next.sceneId !== first.sceneId) break;
      if (legacy) {
        if (!times.includes(seconds + next.durationSec) || !next.characterIds.some(id => ids.has(id))) break;
        next.lines.forEach(l => talent.add(l.speakerName));
        if (talent.size > 3) break;
      } else if (!first.takeId || next.takeId !== first.takeId) break;
      next.characterIds.forEach(id => ids.add(id));
      seconds += next.durationSec;
      end = j + 1;
    }
    const pieces = shots.slice(i, end);
    if (pieces.length === 1) out.push(first);
    else {
      const lines: Take['lines'] = [];
      let offset = 0;
      const motionPrompt = pieces.map((p, k) => {
        const start = offset;
        lines.push(...p.lines.map(l => ({ ...l, startSec: l.startSec + start, endSec: l.endSec + start })));
        offset += p.durationSec;
        const opening = p.handoff === 'reverse' ? '换机位，状态接前一刻' :
          p.handoff === 'continue' ? '同机位接动作' : '接续上节';
        return '全段第' + start + '–' + offset + '秒（以下动作从本小节0秒算起）：' +
          (k ? p.camera + '。' + opening + '：' + p.visualPrompt + '。' : '') + p.motionPrompt;
      }).join('\n');
      if (legacy && motionPrompt.length > 3000) out.push(...pieces);
      else out.push({ ...first, title: pieces.map(p => p.title).join(' · ').slice(0, 240),
        characterIds: [...ids], durationSec: seconds, motionPrompt, lines });
    }
    i = end;
  }
  return out;
}
