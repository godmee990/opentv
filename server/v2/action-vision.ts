import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ActionPose, ActionProgress } from '../../shared/v2/actions.ts';
import type { ActionStore } from './action-store.ts';
import { settingsStore } from './settings.ts';
import { auditStore } from './llm-audit-store.ts';
import { resolvePromptSlot } from './prompt-registry.ts';
import { callOpenRouter } from './llm-gateway.ts';

const field = z.string().trim().min(1);
export const translation = z.strictObject({
  englishCategory: field, englishTitle: field, professionalTerms: z.array(field).min(1),
  stagingGuidanceEn: field, stagingGuidanceZh: field, searchAliases: z.array(field),
});

export async function enrich(dir: string, store: ActionStore, send: typeof fetch, progress: ActionProgress, id?: string) {
  const config = settingsStore(dir).read().openrouter;
  const audit = auditStore(dir);
  const poses = store.list().filter(p => !id || p.poseId === id);
  const queue = poses.filter(p => id || (!p.manualOverride && p.visionStatus !== 'enriched'));
  progress.total = poses.length;
  progress.completed = poses.length - queue.length;
  const promptSlotId = 'v2.action_kb.vision_translate';
  const prompt = resolvePromptSlot(promptSlotId, {}, dir);

  async function recognize(pose: ActionPose) {
    let traceId: string | undefined;
    try {
      const images = pose.images.filter(i => i.downloadStatus === 'downloaded')
        .sort((a, b) => Number(b.angleEn === 'side') - Number(a.angleEn === 'side')).slice(0, 2);
      if (!images.length) throw new Error('Sync pose images first');
      const media = await Promise.all(images.map(async i => 'data:image/jpeg;base64,' +
        await readFile(join(dir, 'action-poses', 'thumbs', i.imageId + '.jpg'), 'base64')));
      const record = await callOpenRouter(config, audit, {
        entryPoint: 'action_kb.vision_translate', promptSlotId, model: config.sensitiveModel || config.defaultModel,
        params: { temperature: 0, maxTokens: 1200, responseFormat: { type: 'json_object' } },
        messages: [{ role: 'system', text: prompt.effectivePrompt }, { role: 'user',
          text: JSON.stringify({ category: pose.categoryZh, name: pose.nameZh }),
          attachments: images.map(i => ({ kind: 'image', name: i.imageId, refTag: i.angleEn, mimeType: 'image/jpeg' })),
        }],
      }, send, media);
      traceId = record.traceId;
      if (record.status !== 'ok') throw new Error((record.httpStatus ? 'HTTP ' + record.httpStatus + ' ' : '') +
        (record.upstreamError?.message || record.status));
      const text = record.rawResponse?.text.trim() ?? '';
      if (!text.startsWith('{')) throw new Error(text.slice(0, 512) || 'Missing JSON');
      store.save(pose.poseId, translation.parse(JSON.parse(text)), traceId);
      progress.completed++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!progress.error) Object.assign(progress, { error: message, traceId });
      store.run(db => db.prepare(`UPDATE v2_action_poses SET vision_status='failed',vision_error=?,vision_trace_id=?,
        updated_at=CURRENT_TIMESTAMP WHERE pose_id=?`).run(message, traceId ?? null, pose.poseId));
    }
  }
  async function worker(limit: number) {
    while (limit-- > 0 && !progress.stopped && !progress.error) {
      const pose = queue.shift();
      if (!pose) break;
      await recognize(pose);
    }
  }
  await worker(2);
  await Promise.all(Array.from({ length: 3 }, () => worker(queue.length)));
}
