import { refreshRoles } from './catalog-role.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CallSummary, LlmCallRecord } from '../../shared/v2/types.ts';

export function auditStore(dir: string) {
  function run<T>(work: (db: DatabaseSync) => T): T {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(dir, 'llm-audit.sqlite'));
    try {
      db.exec(`PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS calls (traceId TEXT PRIMARY KEY, record TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS v2_deleted_loras (id TEXT PRIMARY KEY, file_name TEXT, deleted_at TEXT, reason TEXT, legacy_id TEXT, names TEXT);
        CREATE TABLE IF NOT EXISTS v2_loras (id TEXT PRIMARY KEY, record TEXT NOT NULL,
          fileName TEXT GENERATED ALWAYS AS (json_extract(record,'$.fileName')) UNIQUE);
        CREATE TABLE IF NOT EXISTS v2_lora_quality (lora_id TEXT PRIMARY KEY REFERENCES v2_loras(id) ON DELETE CASCADE, stats TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS v2_lora_cards (
          lora_id TEXT PRIMARY KEY REFERENCES v2_loras(id) ON DELETE CASCADE,
          summary_zh TEXT DEFAULT '', summary_en TEXT DEFAULT '', recommended_strength REAL,
          camera_angles_zh_json TEXT DEFAULT '[]', camera_angles_en_json TEXT DEFAULT '[]',
          action_vocab_zh_json TEXT DEFAULT '[]', action_vocab_en_json TEXT DEFAULT '[]',
          pacing_beats_zh_json TEXT DEFAULT '[]', pacing_beats_en_json TEXT DEFAULT '[]',
          sound_cues_en_json TEXT DEFAULT '[]', pitfalls_zh_json TEXT DEFAULT '[]', pitfalls_en_json TEXT DEFAULT '[]',
          status TEXT NOT NULL CHECK(status IN ('pending','ready','failed')), trace_id TEXT, error TEXT,
          manual_override INTEGER DEFAULT 0, updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS v2_author_prefs (id INTEGER PRIMARY KEY, prefs TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS v2_reference_assets (id TEXT PRIMARY KEY, record TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS v2_lora_runs (id TEXT PRIMARY KEY, record TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS runs_by_lora ON v2_lora_runs(json_extract(record,'$.loraId'));
        CREATE TABLE IF NOT EXISTS v2_prompt_overrides (
          slot_id TEXT PRIMARY KEY, custom_text TEXT NOT NULL, note TEXT NOT NULL, updated_at TEXT NOT NULL)`);
      if (!db.prepare('PRAGMA table_info(v2_lora_quality)').all().some(row => row.name === 'pipelineFitOverride')) {
        db.exec('ALTER TABLE v2_lora_quality ADD COLUMN pipelineFitOverride TEXT');
      }
      const columns = new Set(db.prepare('PRAGMA table_xinfo(v2_loras)').all().map(row => row.name));
      for (const key of ['installStatus', 'legacyFileNamesJson', 'downloadUrl', 'fileSizeBytes', 'sha256', 'usageGuide',
        'recommendedParamsJson', 'examplesJson', 'sourceUrl', 'civitaiModelId', 'civitaiVersionId']) {
        if (columns.has(key)) continue;
        const field = key.replace(/Json$/, '');
        const type = key === 'fileSizeBytes' ? 'INTEGER' : 'TEXT';
        db.exec("ALTER TABLE v2_loras ADD COLUMN " + key + " " + type +
          " GENERATED ALWAYS AS (json_extract(record,'$." + field + "'))");
      }
      db.exec('CREATE TABLE IF NOT EXISTS v2_legacy_loras (id TEXT PRIMARY KEY, record TEXT NOT NULL)');
      if (!columns.has('catalog_role')) {
        db.exec("BEGIN IMMEDIATE; ALTER TABLE v2_loras ADD COLUMN catalog_role TEXT NOT NULL DEFAULT 'lora'");
        refreshRoles(db);
        db.exec('COMMIT');
      }
      return work(db);
    } finally {
      db.close();
    }
  }

  function append(record: LlmCallRecord) {
    run(db => db.prepare('INSERT INTO calls VALUES (?, ?)').run(record.traceId, JSON.stringify(record)));
  }

  function get(traceId: string): LlmCallRecord | null {
    const row = run(db => db.prepare('SELECT record FROM calls WHERE traceId = ?').get(traceId));
    return row ? JSON.parse(String(row.record)) : null;
  }

  function list(query: Record<string, string | undefined>) {
    const where: string[] = [];
    const args: string[] = [];
    for (const field of ['entryPoint', 'promptSlotId', 'model', 'status']) {
      if (query[field]) {
        where.push(`json_extract(record, '$.${field}') = ?`);
        args.push(query[field]);
      }
    }
    if (query.q) {
      where.push("instr(lower(json_extract(record, '$.messages', '$.rawResponse', '$.upstreamError')), lower(?)) > 0");
      args.push(query.q);
    }
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(query.limit)) || 30));
    const offset = Math.max(0, Math.trunc(Number(query.offset)) || 0);
    const columns = ['timestamp', 'entryPoint', 'promptSlotId', 'model', 'status', 'httpStatus', 'latencyMs']
      .map(field => `json_extract(record, '$.${field}') AS ${field}`);
    const rows = run(db => db.prepare(`SELECT traceId, ${columns.join(', ')} FROM calls
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY rowid DESC LIMIT ? OFFSET ?`)
      .all(...args, limit + 1, offset));
    return { items: rows.slice(0, limit) as CallSummary[], hasMore: rows.length > limit };
  }
  return { append, get, list, run };
}
