export function h3InputError(locale: string) {
  return locale === 'zh-CN'
    ? '当前模式或素材不适用于 H3，已保留原设置。首尾帧最多两张图，全能参考最多支持 9 张图、3 个视频和 3 段音频，请使用本地素材。'
    : 'H3 kept your previous settings. Use up to two frames, or switch to Reference for up to 9 local images, 3 videos and 3 audio files.';
}
