import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import { MAX_EPISODE_SEC, shootingDurations, supportsTimedTakes } from '../../shared/adapt-timing.ts';
import type { AdaptDraft, AdaptedShotSpec } from '../../shared/remake-types.ts';
import { editedLines, type SceneLine } from '../../shared/scene-dialogue.ts';
import type { ModelDescriptor } from '../../shared/types.ts';
import type { OpenDesignChatMessage } from '../providers/opendesign.ts';
import type { Generate } from './episode-agent.ts';
import { parseScenes, scenePrompt } from './scene-plan.ts';
import { RemakeError } from './url-ingest.ts';

type Turn = Pick<SceneLine, 'speakerName' | 'text'>;

// The text area edits dialogue. The previous timing may describe older wording
// and may no longer fit, so use it only to resolve unlabelled speakers.
function currentLines(shot: AdaptedShotSpec): Turn[] {
  try {
    const previous = shot.lines ?? [];
    return editedLines(shot.dialogue, previous, MAX_EPISODE_SEC).map(({ speakerName, text }) => ({ speakerName, text }));
  } catch {
    throw new RemakeError(422, 'SCENE_LINES', '第 ' + shot.index + ' 段对白无法重排。请按每行“角色：台词”填写，确认单集能说完。');
  }
}

// A change of camera or a split within a speaker's turn is fine. Keep scene
// boundaries, including silent scenes, as well as every word and speaker.
function transcript(shots: { sceneId: string; lines: Turn[] }[]) {
  const scenes: { sceneId: string; turns: Turn[] }[] = [];
  for (const { sceneId, lines } of shots) {
    if (scenes.at(-1)?.sceneId !== sceneId) scenes.push({ sceneId, turns: [] });
    const turns = scenes.at(-1)!.turns;
    for (const { speakerName, text } of lines) {
      const last = turns.at(-1);
      if (last?.speakerName === speakerName) last.text += text;
      else turns.push({ speakerName, text });
    }
  }
  return JSON.stringify(scenes);
}

export async function replanDraft(
  draft: AdaptDraft, video: ModelDescriptor, generate: Generate, models: string[],
): Promise<AdaptDraft> {
  if (!supportsTimedTakes(video)) {
    throw new RemakeError(422, 'SCENE_DURATION', '请选有原声且已公布可用时长的视频模型。');
  }
  const times = shootingDurations(video);
  const shots = draft.shots.map(s => ({
    title: s.title, durationSec: s.durationSec, sceneId: s.sceneId, characterIds: s.characterIds,
    camera: s.camera, handoff: s.handoff, visualPrompt: s.visualPrompt, motionPrompt: s.motionPrompt,
    lines: currentLines(s),
  }));
  const locked = transcript(shots);
  const source = JSON.stringify({
    logline: draft.logline,
    characters: draft.characters.map(({ id, name }) => ({ id, name })),
    scenes: draft.scenes.map(({ id, name }) => ({ id, name })),
    shots,
  });
  if (/(?:https?|file):\/\/|data:(?:video|image|audio)\/|\/(?:Users|home|private|tmp|api|assets)\/|[a-z]:\\\\/i.test(source)) {
    throw new RemakeError(422, 'INVALID_INPUT', '剧本文字含链接或文件路径，请移除后再重排。');
  }

  const system = resolvePromptSlot('opentv.replan', { scene: scenePrompt(times, draft.aspectRatio), times: times.join('/'), maxSeconds: MAX_EPISODE_SEC }).effectivePrompt;
  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const messages: OpenDesignChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: source },
    ];
    if (problem) messages.push({ role: 'user', content: resolvePromptSlot('opentv.replan.retry', { problem }).effectivePrompt });
    let result: Awaited<ReturnType<Generate>>;
    try {
      result = await generate(messages, models, 16384);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      if (attempt) throw new RemakeError(502, 'ADAPT_LLM_FAILED', '编导未能完成重排，原稿未变。请稍后重试。');
      problem = '编导未返回完整的拍摄计划。';
      continue;
    }
    // Only a new performance plan can cross this boundary. The response
    // cannot replace the cast, photo bindings, scene IDs or title.
    const parsed = parseScenes({
      adaptedTitle: draft.adaptedTitle, logline: draft.logline,
      characters: draft.characters, scenes: draft.scenes, shots: result.data?.shots,
    }, times);
    if (!parsed.value) {
      problem = parsed.error;
      continue;
    }
    if (transcript(parsed.value.shots) !== locked) {
      problem = '场景顺序、说话人或对白与原稿不符。';
      continue;
    }
    const next = structuredClone(draft);
    delete next.initialReview;
    delete next.initialReviewReason;
    next.modelUsed = result.modelUsed;
    next.recommendedVideoModel = video.id;
    next.shots = parsed.value.shots.map(({ takeId, timeJump, ...shot }, i) => ({ ...shot, index: i + 1 }));
    return next;
  }
  throw new RemakeError(422, 'SCENE_PLAN_INVALID', '无法在当前模型时长内保留原稿。' + problem + ' 原稿未变，可重试或换模型。');
}
