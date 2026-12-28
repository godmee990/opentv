import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import { MAX_EPISODE_SEC } from '../../shared/adapt-timing.ts';

// A generation segment may contain several camera setups and speaking turns.
export function sceneWritingDirection(maxSeconds: number): string {
  const limit = Number.isFinite(maxSeconds) && maxSeconds > 0
    ? '每段最多 ' + Math.min(maxSeconds, MAX_EPISODE_SEC) + ' 秒'
    : '每段按当前模型可拍时长安排';
  return resolvePromptSlot('opentv.scene.writing', { limit, MAX_EPISODE_SEC }).effectivePrompt;
}
