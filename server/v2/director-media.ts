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

function source(dir: string, run: LoraRun) {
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

export async function lastFrame(dir: string, shotId: string, run: LoraRun, offset: number) {
  const ffmpeg = await binary();
  const input = source(dir, run);
  const { duration } = await probe(ffmpeg, input, run.durationSec);
  const relative = 'continuity/' + shotId + '-last-' + run.runId + '.jpg';
  await mkdir(join(dir, 'continuity'), { recursive: true });
  const temp = join(dir, 'continuity', randomUUID() + '.jpg');
  try {
    for (const seek of [['-ss', String(Math.max(0, duration - offset))], ['-sseof', String(-offset)], ['-ss', '0']]) {
      await runCommand(ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', ...seek, '-i', input,
        '-frames:v', '1', '-q:v', '2', temp], { timeout: 60000 });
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
  const inputs = clips.map(run => source(dir, run));
  const path = 'director-renders/' + id + '-final.mp4';
  await mkdir(join(dir, 'director-renders'), { recursive: true });
  const temp = join(dir, 'director-renders', randomUUID() + '.mp4');
  try {
    if (inputs.length === 1) await copyFile(inputs[0], temp);
    else {
      const ffmpeg = await binary();
      const { width, height } = clips[0];
      const graph: string[] = [];
      let videos = '', audio = '[a0]';
      for (const [i, file] of inputs.entries()) {
        const meta = await probe(ffmpeg, file, clips[i].durationSec);
        const size = width + ':' + height;
        graph.push('[' + i + ':v:0]setpts=PTS-STARTPTS,scale=' + size + ':force_original_aspect_ratio=decrease,pad='
          + size + ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p[v' + i + ']');
        videos += '[v' + i + ']';
        const src = meta.audio ? '[' + i + ':a:0]aresample=48000' : 'anullsrc=r=48000:cl=stereo';
        const pad = i < inputs.length - 1 && fade > 0;
        const label = '[a' + i + ']';
        graph.push(src + ',aformat=channel_layouts=stereo,apad,atrim=duration=' + meta.duration
          + ',asetpts=PTS-STARTPTS' + (pad ? ',asplit[body' + i + '][end' + i + ']' : label));
        if (pad) {
          // Mirror the outgoing audio tail so the overlap never shortens the video timeline.
          graph.push('[end' + i + ']atrim=start=' + Math.max(0, meta.duration - fade)
            + ',areverse,asetpts=PTS-STARTPTS,apad,atrim=duration=' + fade + '[tail' + i + ']');
          graph.push('[body' + i + '][tail' + i + ']concat=n=2:v=0:a=1' + label);
        }
        if (i) {
          const next = '[mix' + i + ']';
          graph.push(audio + '[a' + i + ']' + (fade ? 'acrossfade=d=' + fade : 'concat=n=2:v=0:a=1') + next);
          audio = next;
        }
      }
      graph.push(videos + 'concat=n=' + inputs.length + ':v=1:a=0[out]');
      await runCommand(ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', ...inputs.flatMap(file => ['-i', file]),
        '-filter_complex', graph.join(';'), '-map', '[out]', '-map', audio, '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', temp], { timeout: 600000 });
    }
    await rename(temp, join(dir, path));
    return path;
  } finally {
    await rm(temp, { force: true });
  }
}
