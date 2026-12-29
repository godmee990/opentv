import { expansionModel, type Lora } from '../../shared/v2/lab.ts';
import type { Batch, BatchItem } from '../../shared/v2/batch-eval.ts';
import { cardContext, readCard } from './card-store.ts';
import { labStore, LabError } from './lab-store.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter } from './llm-gateway.ts';
import { settingsStore } from './settings.ts';
import { resolvePromptSlot } from './prompt-registry.ts';
import type { batchStore } from './batch-store.ts';

function fallbackContext(lora: Lora) {
  return [lora.usageGuide, lora.notes, lora.recommendedParams?.samplePrompt, lora.examples?.[0]?.prompt]
    .filter(Boolean).join('\n').split(/\r?\n/)
    .filter(line => !/\b(?:riotmodels|patreon|ko-fi|subscribe|sponsor|paid promo|support me|buy me a coffee)\b/i.test(line))
    .map(line => line.replace(/!?\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/gi, '').trim())
    .filter(Boolean).join('\n').slice(0, 800).trimEnd();
}

function sections(item: BatchItem, draft: string, triggers: string, sound: string) {
  const pose = item.poseId ? '\n<Picture 3>: pose and camera angle only.' : '';
  return [
    'subject_definitions:\n<Subject 1>: man from <Picture 1>.\n<Subject 2>: woman from <Picture 2>.' + pose,
    'summary:\n[reference generation] ' + draft,
    'retention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved - face and wardrobe.\n' +
      '<Subject 2> (appears in [Shot 1]): fully_preserved - face and wardrobe.',
    'detailed_description:\nNatural light, continuous motion.\n[Shot 1] ' + [draft, triggers].filter(Boolean).join(' '),
    'overall_soundscape:\n' + (sound || 'Quiet room tone and movement in sync with the action.'),
    'non_diegetic_music:\nN/A',
  ].join('\n\n');
}

export async function prepareBatch(dir: string, send: typeof fetch, store: ReturnType<typeof batchStore>, batch: Batch,
  signal: AbortSignal, retry?: BatchItem) {
  const router = settingsStore(dir).read().openrouter;
  const audit = auditStore(dir);
  const { loras } = labStore(dir);
  const promptSlotId = 'v2.batch_eval.draft_from_card';
  const system = resolvePromptSlot(promptSlotId, {}, dir).effectivePrompt;
  const { modelUsed } = expansionModel(router, 'sensitive');
  async function prepare(item: BatchItem) {
    item.status = 'preparing';
    item.error = null;
    item.draftTraceId = null;
    item.expandTraceId = null;
    store.save(item);
    try {
      const lora = loras.requireActive(item.loraId);
      const card = readCard(dir, item.loraId);
      const triggers = item.includeTriggerWords ? lora.triggerWords : '';
      const pose = item.poseId && audit.run(db => db.prepare('SELECT name_zh,staging_guidance_en FROM v2_action_poses WHERE pose_id=?').get(item.poseId));
      const text = [batch.mode, batch.durationSec + 's', '<Picture 1> male, <Picture 2> female',
        pose && '<Picture 3> pose: ' + JSON.stringify(pose), lora.displayName, triggers,
        cardContext(card) || fallbackContext(lora)].filter(Boolean).join('\n');
      const result = await callOpenRouter(router, audit, {
        entryPoint: 'batch_eval.draft_from_card', model: modelUsed, promptSlotId, activeSlotIds: [promptSlotId],
        params: { temperature: 0.3, maxTokens: 4096, responseFormat: { type: 'json_object' } },
        messages: [{ role: 'system', text: system }, { role: 'user', text }],
      }, (url, init) => {
        signal.throwIfAborted();
        return send(url, init);
      });
      item.draftTraceId = result.traceId;
      if (result.rawResponse?.finishReason === 'error') throw new LabError('Upstream stream interrupted (finishReason: error)');
      if (result.rawResponse?.finishReason === 'length') throw new LabError('Draft truncated (finishReason: length)');
      const raw = result.rawResponse?.text.trim();
      if (result.status !== 'ok' || !raw) throw new LabError([result.httpStatus, result.upstreamError?.message || 'Empty draft'].join(' '));
      let draft;
      try {
        draft = JSON.parse(raw);
      } catch {
        throw new LabError('Invalid JSON draft from model');
      }
      if (typeof draft?.draftZh !== 'string' || !draft.draftZh.trim()) throw new LabError('Invalid shot draft');
      const sound = card?.soundCuesEn.join(', ') ?? '';
      item.draftZh = draft.draftZh;
      item.ref2vaPromptEn = sections(item, draft.draftEn || item.draftZh, triggers, sound);
      item.ref2vaPromptZh = sections(item, item.draftZh, triggers, sound);
      item.status = 'prepared';
    } catch (error) {
      item.error = error instanceof LabError ? error.message : 'Cannot prepare draft';
      item.status = 'failed';
    }
    if (signal.aborted) item.status = 'skipped';
    store.save(item);
  }
  if (retry) {
    await prepare(retry);
    if (!signal.aborted) store.status(batch.batchId, retry.status === 'prepared' ? 'ready' : 'failed');
    return;
  }
  let failures = 0;
  while (!signal.aborted) {
    const pair = store.get(batch.batchId).items.filter(i => i.included && i.status === 'pending').slice(0, 2);
    if (!pair.length) break;
    await Promise.all(pair.map(prepare));
    for (const item of pair) failures = item.status === 'failed' ? failures + 1 : 0;
    if (failures >= 2) break;
  }
  if (signal.aborted) return;
  store.status(batch.batchId, failures >= 2 || !store.get(batch.batchId).items.some(i => i.status === 'prepared') ? 'failed' : 'ready');
}
