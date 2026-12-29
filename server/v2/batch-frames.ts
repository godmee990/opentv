import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { LoraRun } from '../../shared/v2/lab.ts';
import { runCommand } from '../child-processes.ts';
import { LabError } from './lab-store.ts';

const offsets = [0, 0.33, 0.66, 0.95];
export async function extractFrames(dir: string, run: LoraRun) {
  const frames: string[] = [];
  try {
    const { resolveMediaBinaries } = await import('../media/ffmpeg.ts');
    const { ffmpeg } = await resolveMediaBinaries();
    if (!ffmpeg || !run.outputVideoPath) return [];
    await mkdir(join(dir, 'frames'), { recursive: true });
    for (const offset of offsets) {
      const file = join('frames', run.runId + '-' + frames.length + '.jpg');
      await runCommand(ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', '-ss', String(run.durationSec * offset),
        '-i', join(dir, run.outputVideoPath), '-frames:v', '1', '-q:v', '3', join(dir, file)], { timeout: 15000 });
      if (!(await stat(join(dir, file))).size) return [];
      frames.push(file);
    }
    return frames;
  } catch {
    console.warn('Batch contact strip unavailable for run', run.runId);
    return [];
  }
}

export async function readFrame(dir: string, runId: string, index: string) {
  if (!z.uuid().safeParse(runId).success || !/^[0-3]$/.test(index)) throw new LabError('Unknown frame', 404);
  try {
    return await readFile(join(dir, 'frames', runId + '-' + index + '.jpg'));
  } catch {
    throw new LabError('Frame unavailable', 404);
  }
}
