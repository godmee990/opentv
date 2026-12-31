import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { copyFile, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { LoraRun } from '../../shared/v2/lab.ts';
import { runCommand } from '../child-processes.ts';
import { LabError } from './lab-store.ts';

async function binary() {
  const { resolveMediaBinaries } = await import('../media/ffmpeg.ts');
  const { ffmpeg } = await resolveMediaBinaries();
  if (!ffmpeg) throw new LabError('Set FFMPEG_PATH to enable director media');
  return ffmpeg;
}

type Clip = Pick<LoraRun, 'runId' | 'status' | 'durationSec' | 'outputVideoPath'>;

export function videoSource(dir: string, run: Clip) {
  if (!run.outputVideoPath || run.status !== 'succeeded') throw new LabError('Missing completed video');
  const path = join(dir, run.outputVideoPath);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new LabError('Video file missing');
  return path;
}

async function probe(ffmpeg: string, path: string, fallback: number) {
  const { stderr } = await runCommand(ffmpeg, ['-nostdin', '-hide_banner', '-i', path,
    '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'], { timeout: 30000 });
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
  return { audio: /Stream #\d+:\d+[^\n]*Audio:/.test(stderr),
    duration: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : fallback };
}

export async function lastFrame(dir: string, shotId: string, run: Clip | { source: string; cacheKey: string }, offset: number) {
  const relative = 'source' in run ? 'continuity/preview-' + run.cacheKey + '.jpg'
    : 'continuity/' + shotId + '-last-' + run.runId + '.jpg';
  if ('source' in run && lstatSync(join(dir, relative), { throwIfNoEntry: false })?.size) return relative;
  const ffmpeg = await binary();
  const input = 'source' in run ? run.source : videoSource(dir, run);
  const { duration } = await probe(ffmpeg, input, 'source' in run ? 0 : run.durationSec);
  await mkdir(join(dir, 'continuity'), { recursive: true });
  const temp = join(dir, 'continuity', randomUUID() + '.jpg');
  try {
    const seeks = offset ? [['-ss', String(Math.max(0, duration - offset))], ['-sseof', String(-offset)]] : [];
    // At EOF there may be no frame after the seek. Keep the last decoded frame of the final second.
    for (const seek of [...seeks, null]) {
      const output = seek ? ['-frames:v', '1'] : ['-update', '1'];
      await runCommand(ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', ...(seek ?? ['-sseof', '-1']), '-i', input,
        ...output, '-q:v', '2', temp], { timeout: 60000 });
      if (lstatSync(temp, { throwIfNoEntry: false })?.size) {
        await rename(temp, join(dir, relative));
        return relative;
      }
    }
    throw new LabError('No decodable frame');
  } finally {
    await rm(temp, { force: true });
  }
}

export async function stitch(dir: string, id: string, clips: LoraRun[], fade: number) {
  if (!clips.length) throw new LabError('Render at least one shot');
  const inputs = clips.map(run => videoSource(dir, run));
  const path = 'director-renders/' + id + '-final.mp4';
  await mkdir(join(dir, 'director-renders'), { recursive: true });
  const temp = join(dir, 'director-renders', randomUUID() + '.mp4');
  try {
    if (inputs.length === 1) await copyFile(inputs[0], temp);
    else {
      const ffmpeg = await binary();
      const { width, height } = clips[0];
      const graph: string[] = [];
      const streams: string[] = [];
      for (const [i, file] of inputs.entries()) {
        const meta = await probe(ffmpeg, file, clips[i].durationSec);
        const size = width + ':' + height;
        graph.push('[' + i + ':v:0]setpts=PTS-STARTPTS,scale=' + size + ':force_original_aspect_ratio=decrease,pad='
          + size + ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p[v' + i + ']');
        const dur = meta.duration;
        const effFade = Math.min(fade, Math.max(0.05, dur / 4));
        const audio = meta.audio ? '[' + i + ':a:0]aresample=48000,aformat=channel_layouts=stereo,apad'
          : 'anullsrc=r=48000:cl=stereo';
        const filters = [audio, 'atrim=duration=' + dur];
        if (fade > 0 && i > 0) filters.push('afade=t=in:st=0:d=' + effFade);
        if (fade > 0 && i < inputs.length - 1) {
          filters.push('afade=t=out:st=' + Math.max(0, dur - effFade) + ':d=' + effFade);
        }
        graph.push(filters.join(',') + ',asetpts=PTS-STARTPTS[a' + i + ']');
        streams.push('[v' + i + '][a' + i + ']');
      }
      graph.push(streams.join('') + 'concat=n=' + inputs.length + ':v=1:a=1[outv][outa]');
      await runCommand(ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', ...inputs.flatMap(file => ['-i', file]),
        '-filter_complex', graph.join(';'), '-map', '[outv]', '-map', '[outa]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', temp], { timeout: 600000 });
    }
    await rename(temp, join(dir, path));
    return path;
  } catch (error) {
    if (error instanceof LabError) throw error;
    const { code, stderr } = error as { code?: number | string; stderr?: string };
    const detail = stderr?.trim().slice(-500) || (error instanceof Error ? error.message : String(error));
    throw new LabError('FFmpeg stitch failed: ' + (code == null ? '' : 'exit ' + code + ' ') + detail, 502);
  } finally {
    await rm(temp, { force: true });
  }
}
