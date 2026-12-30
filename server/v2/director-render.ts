import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buildFl2vaPrompt, usesPrevLastFrame, type DirectorShot } from '../../shared/v2/director-studio.ts';
import { buildRef2vaManifest, type LoraRun } from '../../shared/v2/lab.ts';
import { outputSize } from '../../shared/v2/quality.ts';
import { settingsStore } from './settings.ts';
import { stage } from './progress.ts';
import { lastFrame, videoSource } from './director-media.ts';
import { applyContinuityTag, shotReferences } from './director-references.ts';
import type { directorStore } from './director-store.ts';
import type { Engine } from './director-studio.ts';
import { LabError, labStore } from './lab-store.ts';

export function directorRender(dir: string, engine: Engine, store: ReturnType<typeof directorStore>, send: typeof fetch) {
  const { runs, loras } = labStore(dir);

  async function extract(s: DirectorShot, next?: DirectorShot, offset = next?.continuityFrameOffsetSec ?? 0.15) {
    if (!s.runId) throw new LabError('Render the previous shot first');
    const path = await lastFrame(dir, s.shotId, runs.get(s.runId), offset);
    if (next && usesPrevLastFrame(next.continuityMode)) {
      store.save({ ...next, continuityFramePath: path, continuityFrameOffsetSec: offset,
        continuityStale: next.status === 'done' });
    }
    return path;
  }

  async function render(s: DirectorShot, autoInstall: boolean, signal: AbortSignal,
    submitted?: (value: { shot: DirectorShot; run: LoraRun }) => void) {
    if (!s.loraId || !s.ref2vaPrompt.trim()) throw new LabError('Choose a LoRA and confirm an English prompt');
    if (s.durationSec < 5) throw new LabError('Sequence shots require 5–15 seconds');
    const rows = store.shots(s.sessionId);
    const prev = rows[s.shotIndex - 2];
    const next = rows[s.shotIndex];
    if (usesPrevLastFrame(s.continuityMode)) {
      if (!prev?.runId) throw new LabError('Render the previous shot first');
      videoSource(dir, runs.get(prev.runId));
      if (s.continuityStale || !s.continuityFramePath?.endsWith('-last-' + prev.runId + '.jpg')
        || !existsSync(join(dir, s.continuityFramePath))) {
        s.continuityFramePath = await extract(prev, s);
      }
    }
    let item = loras.requireActive(s.loraId);
    if (item.rating === 'rejected') throw new LabError('Rejected LoRA');
    if (item.installStatus !== 'installed') {
      if (!autoInstall) throw new LabError('LoRA not installed');
      const transfer = engine.install(item.id);
      while (transfer.status === 'downloading') await delay(1000, undefined, { signal });
      if (transfer.status !== 'installed') throw new LabError(transfer.error || 'LoRA install failed');
      item = loras.requireActive(item.id);
    }
    signal.throwIfAborted();
    const files = shotReferences(dir, s);
    const tag = buildRef2vaManifest(files).find(a => a.id === 'prev_last_frame')?.refTag;
    if (usesPrevLastFrame(s.continuityMode) && !tag) throw new LabError('Missing continuity frame');
    const locked = s.continuityMode === 'prev_last_frame_first';
    if (tag && !locked) {
      s.ref2vaPrompt = applyContinuityTag(s.ref2vaPrompt, tag, false);
      if (s.ref2vaPromptZh) s.ref2vaPromptZh = applyContinuityTag(s.ref2vaPromptZh, tag, true);
    }
    const triggers = s.includeTriggerWords ? s.customTriggerWords ?? item.triggerWords : '';
    let run = await engine.submit({
      ...(locked && { h3Mode: 'fl2va' }),
      ...outputSize(s.qualityPreset), durationSec: s.durationSec, seed: s.seed ?? randomInt(2147483647),
      loraId: item.id, loraStrength: s.loraStrength, assetIds: files.map(a => a.id), jobType: s.jobType,
      contentMode: 'sensitive', userDraft: s.shotScript,
      finalPrompt: locked ? buildFl2vaPrompt(s.ref2vaPrompt, s.shotScript, triggers) : s.ref2vaPrompt,
      llmTraceId: s.polishTraceId ?? s.expandTraceId, reusedPromptFromRunId: null,
    }, files, item, signal);
    function cancel() {
      const active = runs.get(run.runId);
      if (active.status !== 'running' && active.status !== 'queued') return;
      const { comfyUrl } = settingsStore(dir).read().localH3;
      const queued = active.status === 'queued';
      void send(comfyUrl + (queued ? '/queue' : '/interrupt'), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(queued ? { delete: [active.h3JobId] } : { prompt_id: active.h3JobId }),
      }).catch(() => console.warn('ComfyUI cancellation request failed'));
      stage(active, 'failed');
      runs.save(active.runId, { ...active, status: 'failed', error: 'Cancelled', updatedAt: new Date().toISOString() });
      store.save({ ...s, status: 'ref2va_ready', error: null });
    }
    if (signal.aborted) {
      cancel();
      signal.throwIfAborted();
    }
    const shot = store.save({ ...s, error: null, continuityStale: false, runId: run.runId, status: 'rendering' });
    if (next && usesPrevLastFrame(next.continuityMode) && (next.continuityFramePath || next.status === 'done')) {
      next.continuityStale = true;
      store.save(next);
    }
    submitted?.({ shot, run });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      while (run.status === 'running' || run.status === 'queued') {
        await delay(1000, undefined, { signal });
        run = runs.get(run.runId);
        if (run.status === 'running' || run.status === 'queued') run = await engine.advance(run, signal);
        signal.throwIfAborted();
      }
    } finally {
      signal.removeEventListener('abort', cancel);
    }
    if (run.status !== 'succeeded') throw new LabError(run.error || 'H3 render failed');
    await extract(store.save({ ...shot, status: 'done' }), next);
  }
  return { extract, render };
}
