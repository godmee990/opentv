import copy from './prompt-copy.json' with { type: 'json' };
import { z } from 'zod';
import type { ActionPose } from '../../shared/v2/actions.ts';
import { fitsRef2VA, type JobStatus } from '../../shared/v2/lora-quality.ts';
import { transaction, type ActionStore } from './action-store.ts';
import { corpus, termsFor } from './action-match.ts';
import { graded } from './quality-store.ts';
import { labStore } from './lab-store.ts';
import { settingsStore } from './settings.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter } from './llm-gateway.ts';
import { resolvePromptSlot } from './prompt-registry.ts';

const field = z.string().trim().min(1).max(600);
const result = z.object({
  selected: z.array(z.object({ loraId: field, score: z.int().min(0).max(100), reasonZh: field, reasonEn: field,
    angleNoteZh: field, angleNoteEn: field })),
  gapReasonZh: field.optional(), gapReasonEn: field.optional(), suggestedSearchTerms: z.array(field).optional(),
});
const broad = /^(missionary( position)?|cowgirl|doggy ?style|from behind|rear entry|standing|straddle|side lying|doggy)$/;

function recall(pose: ActionPose, catalog: ReturnType<typeof corpus>[], excluded: Set<string>) {
  const terms = [...termsFor(pose)].filter(t => !/\b(shot|camera|angle|view|profile)\b/.test(t));
  return catalog.flatMap(({ lora, primary, secondary }) => {
    if (excluded.has(lora.id)) return [];
    let fidelity = 0;
    for (const term of terms) {
      const needle = /\p{Script=Han}/u.test(term) ? term : ' ' + term + ' ';
      const category = broad.test(term) || term === pose.categoryZh || term === pose.englishCategory.toLowerCase();
      if (primary.includes(needle)) fidelity = Math.max(fidelity, category ? 8 : 100);
      else if (secondary.includes(needle)) fidelity = Math.max(fidelity, category ? 2 : 55);
    }
    if (!fidelity) return [];
    const q = lora.quality!;
    const rank = fidelity + q.qualityScore / 5 + (fitsRef2VA(q.pipelineFit) ? 8 : 0)
      + (lora.installStatus === 'installed' ? 6 : 0);
    return [{ lora, rank }];
  }).sort((a, b) => b.rank - a.rank).slice(0, 10).map(({ lora }) => lora);
}

function replace(store: ActionStore, pose: ActionPose, candidates: ReturnType<typeof recall>,
  data: z.infer<typeof result>, trace: string | null) {
  const selected = new Map(candidates.map(l => [l.id, l]));
  if (data.selected.some(s => !selected.has(s.loraId))) throw new Error('Unknown candidate ID');
  store.run(db => transaction(db, () => {
    db.prepare("DELETE FROM v2_action_lora_bindings WHERE pose_id=? AND dismissed=0 AND match_source IN ('auto','semantic_auto')")
      .run(pose.poseId);
    const insert = db.prepare("INSERT OR IGNORE INTO v2_action_lora_bindings " +
      "(pose_id,lora_id,match_source,match_score,matched_terms_json,recommended_strength,priority,notes," +
      "fit_reason_zh,fit_reason_en,angle_note_zh,angle_note_en,rerank_trace_id) VALUES (?,?,'semantic_auto',?,'[]',?,0,'',?,?,?,?,?)");
    let count = 0;
    for (const s of data.selected.sort((a, b) => b.score - a.score)) {
      if (count === 5 || s.score < 60) break;
      const lora = selected.get(s.loraId)!;
      count += Number(insert.run(pose.poseId, s.loraId, s.score, lora.recommendedParams?.strength ?? lora.defaultStrength,
        s.reasonZh, s.reasonEn, s.angleNoteZh, s.angleNoteEn, trace).changes);
    }
    const terms = data.suggestedSearchTerms?.length ? data.suggestedSearchTerms : [pose.englishTitle, ...pose.professionalTerms];
    db.prepare("UPDATE v2_action_poses SET rerank_status='completed',rerank_trace_id=?,gap_reason_zh=?,gap_reason_en=?," +
      "suggested_search_terms_json=? WHERE pose_id=?").run(trace, count ? null : data.gapReasonZh ?? copy.noMatch,
        count ? null : data.gapReasonEn ?? 'No verified posture match', JSON.stringify(count ? [] : terms.slice(0, 6)), pose.poseId);
  }));
}

export async function rerank(dir: string, store: ActionStore, send: typeof fetch, job: JobStatus, poses: ActionPose[]) {
  const config = settingsStore(dir).read().openrouter;
  const promptSlotId = 'v2.action_kb.lora_rerank';
  const prompt = resolvePromptSlot(promptSlotId, {}, dir);
  const catalog = graded(dir, labStore(dir).loras.active())
    .filter(l => l.quality.qualityTier !== 'C' && l.quality.pipelineFit !== 'incompatible').map(corpus);
  const queue = poses.map(pose => {
    const excluded = store.run(db => db.prepare("SELECT lora_id FROM v2_action_lora_bindings WHERE pose_id=? AND (dismissed=1 OR match_source='manual')")
      .all(pose.poseId).map(r => String(r.lora_id)));
    return { pose, candidates: recall(pose, catalog, new Set(excluded)) };
  }).sort((a, b) => Number(!!b.candidates.length) - Number(!!a.candidates.length));

  async function next() {
    const item = queue.shift();
    if (!item) return;
    const { pose, candidates } = item;
    let trace: string | null = null;
    try {
      let data: z.infer<typeof result> = { selected: [] };
      if (candidates.length) {
        const { categoryZh, englishCategory, nameZh, englishTitle, professionalTerms, stagingGuidanceZh, stagingGuidanceEn } = pose;
        const text = JSON.stringify({ categoryZh, englishCategory, nameZh, englishTitle, professionalTerms,
          stagingGuidanceZh, stagingGuidanceEn, candidates: candidates.map(l => ({
            id: l.id, title: l.displayName, author: l.quality?.author, pipelineFit: l.quality?.pipelineFit,
            qualityTier: l.quality?.qualityTier, triggerWords: l.triggerWords.slice(0, 350), description: l.usageGuide?.slice(0, 500),
            example: (l.examples?.find(e => e.prompt)?.prompt ?? l.recommendedParams?.samplePrompt)?.slice(0, 350),
          })) });
        const record = await callOpenRouter(config, auditStore(dir), {
          entryPoint: 'action_kb.lora_rerank', promptSlotId, model: config.sensitiveModel || config.defaultModel,
          params: { temperature: 0, maxTokens: 2500, responseFormat: { type: 'json_object' } },
          messages: [{ role: 'system', text: prompt.effectivePrompt }, { role: 'user', text }],
        }, send);
        trace = record.traceId;
        if (record.httpStatus === 403) job.status = 'stopped';
        if (record.status !== 'ok') throw new Error([record.httpStatus, record.upstreamError?.message || record.status].join(' '));
        const output: unknown = JSON.parse(record.rawResponse?.text ?? '');
        data = result.parse(Array.isArray(output) && output.length === 1 ? output[0] : output);
      }
      replace(store, pose, candidates, data, trace);
      job.succeeded++;
    } catch (error) {
      store.run(db => db.prepare("UPDATE v2_action_poses SET rerank_status='failed',rerank_trace_id=? WHERE pose_id=?")
        .run(trace, pose.poseId));
      job.failed++;
      job.error = String(error).slice(0, 400);
      job.traceId = trace ?? undefined;
    }
    job.processed++;
  }
  for (let i = 0; i < 2 && job.status === 'running' && queue.length; i++) await next();
  if (job.failed && !job.succeeded) job.status = 'stopped';
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (queue.length && job.status === 'running') await next();
  }));
  if (job.status === 'running') job.status = 'completed';
}
