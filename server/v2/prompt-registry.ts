import storyStyles from '../../shared/v2/story-styles.json' with { type: 'json' };
import copy from './prompt-copy.json' with { type: 'json' };
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stageIds, type PromptPreview, type PromptSlot, type PromptSlotDefinition, type StageId,
  type WorkflowStageNode } from '../../shared/v2/prompts.ts';
import baselines from './baselines.json' with { type: 'json' };
import info from './slot-info.json' with { type: 'json' };
import workflow from './workflow.json' with { type: 'json' };
import { auditStore } from './llm-audit-store.ts';

const directory = new AsyncLocalStorage<string>();
export const promptDirectory = () => directory.getStore();
export function withPromptDirectory<T>(dir: string, work: () => T) {
  return directory.run(dir, work);
}

export const stages: WorkflowStageNode[] = stageIds.map(id => ({
  id, ...workflow[id], downstreamStageIds: workflow[id].downstreamStageIds as StageId[],
  upstreamStageIds: stageIds.filter(from => workflow[from].downstreamStageIds.some(to => to === id)),
}));
export const edges = stages.flatMap(node => node.downstreamStageIds.map(to => ({ from: node.id, to })));

const token = /\{\{(\w+)\}\}/g;
export const definitions = new Map<string, PromptSlotDefinition>();
const templates: Record<string, { baselineText: string; sourceRef: string }> = { ...baselines };
for (const [id, baselineText] of Object.entries(storyStyles)) {
  templates['opentv.interactive.' + id] = { baselineText, sourceRef: 'shared/interactive-types.ts#STORY_STYLE_PRESETS.' + id };
}
for (const slotId of Object.keys(info) as Array<keyof typeof info>) {
  const { baselineText, sourceRef } = templates[slotId];
  const { titleZh, titleEn, trigger, input, stageId, contract, impact } = info[slotId];
  const [descriptionZh, descriptionEn] = input.split('/');
  const [outputContractZh, outputContractEn = outputContractZh] = contract.split('/');
  const [impactWarningZh, impactWarningEn] = impact.split('/');
  const names = new Set(Array.from(baselineText.matchAll(token), m => m[1]));
  const summary = slotId === 'opentv.agent.summary';
  if (summary) names.add('instruction');
  const inputs = [{ name: 'context', descriptionZh, descriptionEn, required: true }];
  for (const name of names) {
    inputs.push({ name, descriptionZh: copy.variable + name, descriptionEn: 'Runtime field ' + name,
      required: !['refNote', 'extraContext', 'liveAction', 'styleSuffix', 'pointerLaneNote'].includes(name) });
  }
  definitions.set(slotId, Object.freeze({
    slotId, stageId: stageId as StageId, titleZh, titleEn, sourceRef, baselineText,
    group: slotId === 'opentv.agent.adult' ? 'v2_sensitive' : slotId.startsWith('opentv.') ? 'opentv_original'
      : slotId.endsWith('sensitive_framing') || ['batch_eval', 'action_knowledge', 'rated_director', 'lora_knowledge'].includes(stageId) ? 'v2_sensitive' : 'v2_ref2va',
    triggerEntryPoints: [trigger], inputs, outputContractZh, outputContractEn, impactWarningZh, impactWarningEn,
    purposeZh: copy.using + descriptionZh + '，' + titleZh,
    purposeEn: titleEn + ' using ' + descriptionEn.toLowerCase() + '.',
    injectedRulesNoteZh: summary ? copy.language : copy.rules,
    injectedRulesNoteEn: summary ? 'The session language rule is appended.' :
      'Only supplied {{variables}} are substituted. Missing values remain visible. No additional suffix.',
  }));
}

export type PromptVariables = Record<string, string | number>;
export function resolvePromptSlot(slotId: string, variables: PromptVariables = {}, dir = directory.getStore()): PromptPreview {
  const definition = definitions.get(slotId);
  if (!definition) throw new Error('Unknown prompt slot ' + slotId);
  const { baselineText } = definition;
  const row = dir && existsSync(join(dir, 'llm-audit.sqlite'))
    ? auditStore(dir).run(db => db.prepare('SELECT custom_text FROM v2_prompt_overrides WHERE slot_id = ?').get(slotId))
    : undefined;
  const activeText = row ? String(row.custom_text) : baselineText;
  const injectedSuffix = slotId === 'opentv.agent.summary' && variables.instruction
    ? '\n' + variables.instruction : '';
  const rendered = activeText.replace(token, (match, name) =>
    Object.hasOwn(variables, name) ? String(variables[name]) : match);
  return { slotId, source: row ? 'custom' : 'baseline', baselineText, activeText, injectedSuffix,
    effectivePrompt: rendered + injectedSuffix };
}

export function promptStore(dir: string) {
  const { run } = auditStore(dir);
  function list(): PromptSlot[] {
    return run(db => {
      const rows = db.prepare('SELECT * FROM v2_prompt_overrides').all();
      const overrides = new Map(rows.map(row => [String(row.slot_id), row]));
      const calls = db.prepare(`SELECT json_extract(record, '$.promptSlotId') AS id, count(*) AS total FROM calls
        WHERE json_extract(record, '$.timestamp') >= ? GROUP BY id`).all(new Date(Date.now() - 7 * 86400000).toISOString());
      const counts = new Map(calls.map(row => [String(row.id), Number(row.total)]));
      return Array.from(definitions.values(), definition => {
        const row = overrides.get(definition.slotId);
        return { ...definition, activeText: row ? String(row.custom_text) : definition.baselineText,
          isModified: !!row, note: row ? String(row.note) : '', updatedAt: row ? String(row.updated_at) : null,
          recentCallCount: counts.get(definition.slotId) ?? 0 };
      });
    });
  }
  function update(id: string, text?: string, note = '') {
    if (text === undefined) run(db => db.prepare('DELETE FROM v2_prompt_overrides WHERE slot_id = ?').run(id));
    else run(db => db.prepare('INSERT OR REPLACE INTO v2_prompt_overrides VALUES (?, ?, ?, ?)')
      .run(id, text, note, new Date().toISOString()));
    return list().find(slot => slot.slotId === id);
  }
  return { list, update };
}
