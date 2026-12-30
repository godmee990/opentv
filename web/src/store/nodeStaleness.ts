import type { CanvasNodeData } from '@shared/types';

const STALE_TRIGGER_KEYS: ReadonlyArray<keyof CanvasNodeData> = [
  'prompt',
  'negativePrompt',
  'dialogueText',
  'model',
  'providerId',
  'mode',
  'aspectRatio',
  'resolution',
  'outscale', 'videoUpscaleUrl',
  'durationSec',
  'generateAudio',
  'voiceId',
  'speakerVoice',
  'audioTrackKind',
  'seed',
  'presets',
  'inputAssets', 'imageMask', 'imageExpand', 'referenceLinks',
  'scriptShots', 'adultDirector', 'adultVideo', 'selectedEntityIds',
  'outputAssets',
  'outputText',
];

export function isFieldEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return false;
    }
  }
  return false;
}

export function patchChangesStaleKeys(
  prevData: CanvasNodeData,
  patch: Partial<CanvasNodeData>,
): { changed: boolean; isInputEdit: boolean } {
  let changed = false;
  let isInputEdit = false;
  for (const key of STALE_TRIGGER_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (!isFieldEqual(prevData[key], patch[key])) {
      changed = true;
      if (key !== 'outputAssets' && key !== 'outputText') {
        isInputEdit = true;
      }
    }
  }
  return { changed, isInputEdit };
}
