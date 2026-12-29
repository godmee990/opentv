import type { SQLOutputValue } from 'node:sqlite';
import workflow from './workflow.json' with { type: 'json' };
import { z } from 'zod';
import { cardLists, type CardFields, type Lora, type PerformanceCard } from '../../shared/v2/lab.ts';
import { graded } from './quality-store.ts';
import { actionStore } from './action-store.ts';
import { strength } from './lab-store.ts';
import { auditStore } from './llm-audit-store.ts';

const list = z.array(z.string().trim().min(1).max(400)).max(12);
export const fields = z.object({
  summaryZh: z.string().trim().max(1000), summaryEn: z.string().trim().max(1000),
  cameraAnglesZh: list, cameraAnglesEn: list, actionVocabZh: list, actionVocabEn: list,
  pacingBeatsZh: list, pacingBeatsEn: list, soundCuesEn: list, pitfallsZh: list, pitfallsEn: list,
  recommendedStrength: strength.nullable(),
});
const columns = cardLists.map(key => key.replace(/[A-Z]/g, c => '_' + c.toLowerCase()) + '_json');

function decode(row: Record<string, SQLOutputValue>): PerformanceCard {
  const lists = Object.fromEntries(cardLists.map((key, i) => [key, JSON.parse(String(row[columns[i]]))]));
  return {
    ...fields.parse({ ...lists, summaryZh: row.summary_zh, summaryEn: row.summary_en, recommendedStrength: row.recommended_strength }),
    status: row.status as PerformanceCard['status'], manualOverride: !!row.manual_override, updatedAt: String(row.updated_at),
    traceId: row.trace_id as string | null, error: row.error as string | null,
  };
}

export function readCard(dir: string, id: string) {
  const row = auditStore(dir).run(db => db.prepare('SELECT * FROM v2_lora_cards WHERE lora_id=?').get(id));
  return row && decode(row);
}

export function cardCatalog(dir: string, loras: Lora[]) {
  const items = graded(dir, loras);
  actionStore(dir).run(db => {
    const bound = new Set(db.prepare('SELECT DISTINCT lora_id FROM v2_action_lora_bindings WHERE dismissed=0').all().map(r => r.lora_id));
    const cards = new Map(db.prepare('SELECT * FROM v2_lora_cards').all().map(row => [row.lora_id, decode(row)]));
    for (const item of items) {
      item.performanceCard = cards.get(item.id);
      item.boundToPose = bound.has(item.id);
    }
  });
  return items;
}

export function saveCard(dir: string, id: string, data: CardFields, trace: string | null, manual: boolean) {
  auditStore(dir).run(db => db.prepare(`INSERT OR REPLACE INTO v2_lora_cards
    (lora_id,summary_zh,summary_en,recommended_strength,${columns.join(',')},status,trace_id,manual_override,updated_at)
    VALUES (?,?,?,?,${columns.map(() => '?').join(',')},'ready',?,?,?)`)
    .run(id, data.summaryZh, data.summaryEn, data.recommendedStrength, ...cardLists.map(k => JSON.stringify(data[k])),
      trace, Number(manual), new Date().toISOString()));
}

export function cardContext(card?: PerformanceCard) {
  if (card?.status !== 'ready') return '';
  return '\n' + workflow.lora_knowledge.titleZh + ' / LoRA Performance Card (reference only, align framing and movement):\n'
    + JSON.stringify(fields.parse(card));
}
