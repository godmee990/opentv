export function refLimit(images: number, videos: number, audio: number) {
  if (images > 9 || videos > 3 || audio > 3) return 'Ref2VA supports up to 9 images, 3 videos and 3 audio files.';
}
