import type { EditorTransitionType } from '../../shared/types.ts';

export function transitionGraph(
  durations: number[], cuts: number[], transitions: (EditorTransitionType | undefined)[],
  fps: number, nativeTransitions: boolean, fadeOutFilter: (index: number, seconds: number) => string,
) {
  const filterSteps: string[] = [];
  const videos: string[] = [];
  const audios: string[] = [];
  for (const [i, seconds] of durations.entries()) {
    let video = `[${i}:v]`;
    // Only the outgoing frame overlaps the next clip, just as in the preview.
    if (cuts[i + 1]) {
      const lastFrame = Math.max(0, Math.round(seconds * fps) - 1);
      filterSteps.push(`${video}split[base${i}][tail${i}]`);
      filterSteps.push(`[tail${i}]trim=start_frame=${lastFrame},setpts=PTS-STARTPTS[still${i}]`);
      video = `[base${i}]`;
    }
    const type = transitions[i];
    const duration = cuts[i];
    if (duration && !nativeTransitions) {
      // blend repeats the outgoing still while the incoming clip advances.
      const progress = `min(1,T/${duration.toFixed(6)})`;
      const fade = (black: number) =>
        `if(lt(${progress},0.5),B+(${black}-B)*2*${progress},${black}+(A-${black})*(2*${progress}-1))`;
      const expression = type === 'fade' ? `c0_expr='${fade(16)}':c1_expr='${fade(128)}':c2_expr='${fade(128)}'`
        : type === 'dissolve' ? `all_expr='B+(A-B)*${progress}'`
        : type === 'wiperight' ? `all_expr='if(lt(X,W*${progress}),A,B)'`
        : `all_expr='if(gte(X,W*(1-${progress})),A,B)'`;
      filterSteps.push(`${video}[still${i - 1}]blend=${expression}[v${i}]`);
      video = `[v${i}]`;
    } else if (duration) {
      const effect = type === 'fade' ? 'fadeblack' : type === 'dissolve' ? 'fade' : type;
      filterSteps.push(`[still${i - 1}]tpad=stop_mode=clone:stop=${Math.ceil(duration * fps)}[hold${i}]`);
      filterSteps.push(`[hold${i}]${video}xfade=transition=${effect}:duration=${duration.toFixed(6)}:offset=0[v${i}]`);
      video = `[v${i}]`;
    }
    videos.push(video);
    // AAC padding must not accumulate across cuts or move a later clip's sound.
    const fadeOut = fadeOutFilter(i, seconds);
    filterSteps.push(`[${i}:a]apad,atrim=duration=${seconds.toFixed(6)},asetpts=PTS-STARTPTS${fadeOut ? ',' + fadeOut : ''}[a${i}]`);
    audios.push(`[a${i}]`);
  }
  filterSteps.push(`${videos.join('')}concat=n=${videos.length}:v=1:a=0[vout]`);
  filterSteps.push(`${audios.join('')}concat=n=${audios.length}:v=0:a=1[aout]`);
  return filterSteps.join(';');
}
