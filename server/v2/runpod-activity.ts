import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../shared/v2/runpod.ts';
import { saveJson } from './settings.ts';

const file = (dir: string) => join(dir, 'runpod-state.json');
const renders = new Map<string, number>();
const closing = new Set<string>();

export function runtime(dir: string): Runtime {
  return existsSync(file(dir)) ? JSON.parse(readFileSync(file(dir), 'utf8')) : {};
}
export function persist(dir: string, state: Runtime) {
  saveJson(file(dir), state);
}
export function touchRunPodActivity(dir: string, now = Date.now()) {
  const state = runtime(dir);
  if (state.activePodId) persist(dir, { ...state, lastActivityAt: now });
}
export function renderingNow(dir: string) {
  return !!renders.get(dir);
}
export function lockShutdown(dir: string, locked: boolean) {
  if (locked) closing.add(dir);
  else closing.delete(dir);
}
export function beginRender(dir: string) {
  if (closing.has(dir)) throw new Error('RunPod shutdown in progress');
  touchRunPodActivity(dir);
  renders.set(dir, (renders.get(dir) ?? 0) + 1);
  return () => {
    const remaining = renders.get(dir)! - 1;
    if (remaining) renders.set(dir, remaining);
    else renders.delete(dir);
    touchRunPodActivity(dir);
  };
}
