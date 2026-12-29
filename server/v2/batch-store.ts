import type { DatabaseSync } from 'node:sqlite';
import type { Batch, BatchItem } from '../../shared/v2/batch-eval.ts';
import { auditStore } from './llm-audit-store.ts';
import { LabError } from './lab-store.ts';

export function batchStore(dir: string) {
  const { run } = auditStore(dir);
  run(db => db.exec(`
    CREATE TABLE IF NOT EXISTS v2_batch_evals (
      batch_id TEXT PRIMARY KEY, title TEXT, mode TEXT, quality_preset TEXT DEFAULT 'fast',
      width INTEGER, height INTEGER, duration_sec INTEGER DEFAULT 5, seed INTEGER,
      auto_install INTEGER DEFAULT 0, status TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS v2_batch_eval_items (
      item_id TEXT PRIMARY KEY, batch_id TEXT REFERENCES v2_batch_evals(batch_id) ON DELETE CASCADE,
      sort_order INTEGER, lora_id TEXT, lora_file_name TEXT, lora_strength REAL, pose_id TEXT,
      pose_image_id TEXT, selected_asset_ids_json TEXT, include_trigger_words INTEGER, included INTEGER DEFAULT 1,
      draft_zh TEXT, draft_trace_id TEXT, ref2va_prompt_en TEXT, ref2va_prompt_zh TEXT, expand_trace_id TEXT,
      run_id TEXT, frames_json TEXT, status TEXT, error TEXT, created_at TEXT, updated_at TEXT,
      UNIQUE(batch_id, sort_order));`));
  function list(id?: string) {
    return run(db => {
      const rows = db.prepare(`SELECT batch_id batchId,title,mode,quality_preset qualityPreset,width,height,
        duration_sec durationSec,seed,auto_install autoInstall,status,created_at createdAt,updated_at updatedAt
        FROM v2_batch_evals WHERE (? IS NULL OR batch_id=?) ORDER BY rowid DESC`).all(id ?? null, id ?? null);
      const items = db.prepare(`SELECT item_id itemId,batch_id batchId,sort_order sortOrder,lora_id loraId,
        lora_file_name loraFileName,lora_strength loraStrength,pose_id poseId,pose_image_id poseImageId,
        selected_asset_ids_json selectedAssetIds,include_trigger_words includeTriggerWords,included,draft_zh draftZh,
        draft_trace_id draftTraceId,ref2va_prompt_en ref2vaPromptEn,ref2va_prompt_zh ref2vaPromptZh,
        expand_trace_id expandTraceId,run_id runId,frames_json frames,status,error,created_at createdAt,updated_at updatedAt
        FROM v2_batch_eval_items WHERE batch_id=? ORDER BY sort_order`);
      return rows.map(row => ({
        ...row, autoInstall: !!row.autoInstall,
        items: items.all(row.batchId).map(i => ({ ...i, included: !!i.included, includeTriggerWords: !!i.includeTriggerWords,
          selectedAssetIds: JSON.parse(String(i.selectedAssetIds)), frames: JSON.parse(String(i.frames)) })),
      })) as unknown as Batch[];
    });
  }
  function get(id: string) {
    const batch = list(id)[0];
    if (!batch) throw new LabError('Unknown batch', 404);
    return batch;
  }
  function write(db: DatabaseSync, i: BatchItem) {
    db.prepare(`INSERT INTO v2_batch_eval_items VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(item_id) DO UPDATE SET lora_strength=excluded.lora_strength,included=excluded.included,
      draft_zh=excluded.draft_zh,draft_trace_id=excluded.draft_trace_id,ref2va_prompt_en=excluded.ref2va_prompt_en,
      ref2va_prompt_zh=excluded.ref2va_prompt_zh,expand_trace_id=excluded.expand_trace_id,run_id=excluded.run_id,
      frames_json=excluded.frames_json,status=excluded.status,error=excluded.error,updated_at=excluded.updated_at`)
      .run(i.itemId, i.batchId, i.sortOrder, i.loraId, i.loraFileName, i.loraStrength, i.poseId, i.poseImageId,
        JSON.stringify(i.selectedAssetIds), +i.includeTriggerWords, +i.included, i.draftZh, i.draftTraceId, i.ref2vaPromptEn,
        i.ref2vaPromptZh, i.expandTraceId, i.runId, JSON.stringify(i.frames), i.status, i.error, i.createdAt, new Date().toISOString());
  }
  function create(b: Batch) {
    run(db => {
      db.exec('BEGIN IMMEDIATE');
      db.prepare('INSERT INTO v2_batch_evals VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(b.batchId, b.title, b.mode,
        b.qualityPreset, b.width, b.height, b.durationSec, b.seed, +b.autoInstall, b.status, b.createdAt, b.updatedAt);
      for (const item of b.items) write(db, item);
      db.exec('COMMIT');
    });
    return b;
  }
  function status(id: string, value: Batch['status']) {
    run(db => db.prepare('UPDATE v2_batch_evals SET status=?, updated_at=? WHERE batch_id=?')
      .run(value, new Date().toISOString(), id));
  }
  function includeAll(id: string, included: boolean) {
    run(db => db.prepare(`UPDATE v2_batch_eval_items SET included=?, updated_at=?
      WHERE batch_id=? AND status NOT IN ('preparing','installing','rendering')`)
      .run(+included, new Date().toISOString(), id));
    return get(id);
  }
  function cancel(id: string, draining: boolean) {
    const now = new Date().toISOString();
    run(db => {
      db.exec('BEGIN IMMEDIATE');
      db.prepare("UPDATE v2_batch_eval_items SET status='skipped', updated_at=? WHERE batch_id=? AND status IN ('pending','prepared')")
        .run(now, id);
      db.prepare('UPDATE v2_batch_evals SET status=?, updated_at=? WHERE batch_id=?')
        .run(draining ? 'cancelling' : 'cancelled', now, id);
      db.exec('COMMIT');
    });
    return get(id);
  }
  return { list, get, create, status, includeAll, cancel, save: (item: BatchItem) => run(db => write(db, item)),
    remove: (id: string) => run(db => db.prepare('DELETE FROM v2_batch_evals WHERE batch_id=?').run(id)) };
}
