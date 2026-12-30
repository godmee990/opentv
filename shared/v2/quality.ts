export const qualityPresets = {
  fast: { width: 640, height: 352 },
  standard: { width: 832, height: 480 },
  hd: { width: 1280, height: 736 },
  portrait_fast: { width: 352, height: 640 },
  portrait_standard: { width: 480, height: 832 },
  portrait_hd: { width: 736, height: 1280 },
} as const;

export type QualityPreset = keyof typeof qualityPresets;
export const qualityKeys = Object.keys(qualityPresets) as QualityPreset[];

export function outputSize(qualityPreset: QualityPreset = 'fast') {
  return { qualityPreset, ...qualityPresets[qualityPreset] };
}

export function projectQuality(aspectRatio?: string, saved?: QualityPreset) {
  const [width, height] = (aspectRatio ?? '').split(':').map(Number);
  const portrait = width > 0 && height > width;
  const keys = qualityKeys.filter(key => key.startsWith('portrait_') === portrait);
  const tier = saved?.replace(/^portrait_/, '') ?? 'fast';
  return { keys, qualityPreset: keys.find(key => key.endsWith(tier)) ?? keys[0] };
}
