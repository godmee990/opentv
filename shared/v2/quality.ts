export const qualityPresets = {
  fast: { width: 640, height: 352 },
  standard: { width: 832, height: 480 },
  portrait_fast: { width: 352, height: 640 },
  hd: { width: 1280, height: 736 },
} as const;

export type QualityPreset = keyof typeof qualityPresets;
export const qualityKeys = Object.keys(qualityPresets) as QualityPreset[];

export function outputSize(qualityPreset: QualityPreset = 'fast') {
  return { qualityPreset, ...qualityPresets[qualityPreset] };
}
