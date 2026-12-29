import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ActionPose } from '../../shared/v2/actions.ts';
import { directorSlot, type DirectorMessage, type DirectorSession, type Recommendation } from '../../shared/v2/director-studio.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter } from './llm-gateway.ts';
import { resolvePromptSlot } from './prompt-registry.ts';
import { settingsStore } from './settings.ts';

const suggestion = z.object({
  poseId: z.string(), imageId: z.string().optional(), reason: z.string().catch(''),
  recommendedLoraIds: z.array(z.string()).catch([]), shotDraft: z.string().optional(),
});
const response = z.object({
  reply: z.string().catch(''), shotScript: z.string().catch(''),
  recommendations: z.array(z.unknown()).catch([]),
});

function parseReply(text: string, poses: ActionPose[], pinned?: ActionPose, angle?: string) {
  const block = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  let raw: unknown;
  try {
    raw = JSON.parse(block);
  } catch {
    raw = null;
  }
  const data = response.safeParse(raw).data;
  const recommendations: Recommendation[] = [];
  for (const item of data?.recommendations ?? []) {
    const rec = suggestion.safeParse(item).data;
    const pose = poses.find(p => p.poseId === rec?.poseId);
    if (!rec || !pose || (pinned && pose !== pinned)) continue;
    recommendations.push({
      poseId: pose.poseId, reason: rec.reason, shotDraft: rec.shotDraft || data?.shotScript,
      imageId: angle ?? pose.images.find(i => i.imageId === rec.imageId)?.imageId,
      suggestedLoras: rec.recommendedLoraIds.filter(id => pose.bindings.some(b => b.loraId === id)),
    });
    if (recommendations.length === 3) break;
  }
  if (pinned && !recommendations.length && data?.shotScript) recommendations.push({
    poseId: pinned.poseId, imageId: angle, reason: data.reply, shotDraft: data.shotScript, suggestedLoras: [],
  });
  return { content: data?.reply || data?.shotScript || text, recommendations, shotScript: data?.shotScript };
}

export async function directorChat(dir: string, send: typeof fetch, session: DirectorSession, history: DirectorMessage[],
  message: string, poses: ActionPose[], pinned: ActionPose | undefined, angle: string | undefined, references: string[], card: string) {
  const config = settingsStore(dir).read().openrouter;
  const index = poses.map(p => ({
    poseId: p.poseId, categoryZh: p.categoryZh, categoryEn: p.englishCategory, nameZh: p.nameZh, nameEn: p.englishTitle,
    terms: p.professionalTerms.slice(0, 4), staging: p.stagingGuidanceZh.slice(0, 120),
    loras: p.bindings.slice(0, 5).map(b => ({ id: b.loraId, qualityTier: b.quality?.qualityTier,
      pipelineFit: b.quality?.pipelineFit, fitReason: b.fitReasonEn?.slice(0, 180), installed: b.installStatus === 'installed' })),
  }));
  const context = JSON.stringify({ references, actionKB: index, pinned: pinned && {
    poseId: pinned.poseId, imageId: angle, images: pinned.images,
    stagingGuidanceZh: pinned.stagingGuidanceZh, stagingGuidanceEn: pinned.stagingGuidanceEn,
  } });
  const { sessionId } = session;
  const userMessage: DirectorMessage = {
    sessionId, messageId: randomUUID(), role: 'user', content: message, pinnedPoseId: pinned?.poseId ?? null,
    pinnedImageId: angle ?? null, recommendations: [], traceId: null, createdAt: new Date().toISOString(),
  };
  const record = await callOpenRouter(config, auditStore(dir), {
    entryPoint: 'director.rated_chat', promptSlotId: directorSlot, params: session.params,
    model: session.model || config.sensitiveModel || config.defaultModel,
    messages: [{ role: 'system', text: resolvePromptSlot(directorSlot, {}, dir).effectivePrompt },
      ...history.map(m => ({ role: m.role, text: m.content })), { role: 'user', text: context + card + '\n' + message }],
  }, send);
  const { traceId, status, upstreamError } = record;
  const text = record.rawResponse?.text || upstreamError?.message || status;
  const { content, recommendations, shotScript } = parseReply(text, poses, pinned, angle);
  const assistantMessage: DirectorMessage = {
    sessionId, messageId: randomUUID(), role: 'assistant', content, recommendations, traceId,
    pinnedPoseId: null, pinnedImageId: null, createdAt: new Date().toISOString(),
  };
  return { userMessage, assistantMessage, traceId, status, upstreamError, shotScript };
}
