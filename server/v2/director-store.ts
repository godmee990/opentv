import { settingsStore } from './settings.ts';
import { randomUUID } from 'node:crypto';
import type { SQLOutputValue } from 'node:sqlite';
import { directorSlot, type DirectorMessage, type DirectorSession, type DirectorShot } from '../../shared/v2/director-studio.ts';
import { transaction } from './action-store.ts';
import { LabError } from './lab-store.ts';
import { auditStore } from './llm-audit-store.ts';

function decode<T>(row?: Record<string, SQLOutputValue>): T {
  if (!row) throw new LabError('Director record not found', 404);
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key.replace(/_json$/, '').replace(/_(.)/g, (_, letter) => letter.toUpperCase()),
    key.endsWith('_json') ? JSON.parse(String(value)) : key === 'include_trigger_words' || key === 'ref2va_zh_dirty' ? !!value : value,
  ])) as T;
}

export function directorStore(dir: string) {
  const { run } = auditStore(dir);
  run(db => db.exec(`
    CREATE TABLE IF NOT EXISTS v2_director_sessions (
      session_id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT, params_json TEXT DEFAULT '{}',
      prompt_slot_id TEXT DEFAULT '${directorSlot}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS v2_director_messages (
      message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES v2_director_sessions ON DELETE CASCADE,
      role TEXT CHECK(role IN ('user','assistant')), content TEXT NOT NULL, pinned_pose_id TEXT, pinned_image_id TEXT,
      recommendations_json TEXT DEFAULT '[]', trace_id TEXT, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS v2_director_shots (
      shot_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES v2_director_sessions ON DELETE CASCADE,
      shot_index INTEGER DEFAULT 1, pose_id TEXT, pose_image_id TEXT, selected_asset_ids_json TEXT DEFAULT '[]',
      lora_id TEXT, lora_strength REAL DEFAULT 0.8, include_trigger_words INTEGER DEFAULT 1 CHECK(include_trigger_words IN (0,1)),
      shot_script TEXT DEFAULT '', job_type TEXT DEFAULT 'standard', ref2va_prompt TEXT DEFAULT '', expand_trace_id TEXT,
      seed INTEGER, width INTEGER DEFAULT 640, height INTEGER DEFAULT 352, duration_sec INTEGER DEFAULT 15,
      run_id TEXT, status TEXT DEFAULT 'draft', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(session_id, shot_index));`));

  run(db => transaction(db, () => {
    const columns = new Set(db.prepare('PRAGMA table_info(v2_director_shots)').all().map(row => row.name));
    for (const [name, type] of Object.entries({
      quality_preset: "TEXT DEFAULT 'fast'", custom_trigger_words: 'TEXT', ref2va_prompt_zh: "TEXT DEFAULT ''",
      ref2va_zh_dirty: 'INTEGER DEFAULT 0', translate_trace_id: 'TEXT',
    })) {
      if (!columns.has(name)) db.exec('ALTER TABLE v2_director_shots ADD COLUMN ' + name + ' ' + type);
    }
  }));

  function list() {
    return run(db => db.prepare('SELECT * FROM v2_director_sessions ORDER BY updated_at DESC,rowid DESC')
      .all().map(row => decode<DirectorSession>(row)));
  }
  function session(id: string) {
    return run(db => decode<DirectorSession>(db.prepare('SELECT * FROM v2_director_sessions WHERE session_id=?').get(id)));
  }
  function shot(id: string) {
    return run(db => decode<DirectorShot>(db.prepare('SELECT * FROM v2_director_shots WHERE shot_id=?').get(id)));
  }
  function shots(id: string) {
    return run(db => db.prepare('SELECT * FROM v2_director_shots WHERE session_id=? ORDER BY shot_index')
      .all(id).map(row => decode<DirectorShot>(row)));
  }
  function messages(id: string) {
    return run(db => db.prepare('SELECT * FROM v2_director_messages WHERE session_id=? ORDER BY rowid')
      .all(id).map(row => decode<DirectorMessage>(row)));
  }
  function create(input: Pick<DirectorSession, 'title' | 'model' | 'params'>, assets: string[]) {
    const { qualityPreset, width, height, durationSec } = settingsStore(dir).read().localH3.defaults;
    const id = randomUUID();
    const now = new Date().toISOString();
    run(db => transaction(db, () => {
      db.prepare(`INSERT INTO v2_director_sessions(session_id,title,model,params_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?)`).run(id, input.title, input.model, JSON.stringify(input.params), now, now);
      db.prepare(`INSERT INTO v2_director_shots(shot_id,session_id,selected_asset_ids_json,include_trigger_words,
        quality_preset,width,height,duration_sec,created_at,updated_at) VALUES (?,?,?,1,?,?,?,?,?,?)`)
        .run(randomUUID(), id, JSON.stringify(assets), qualityPreset, width, height, durationSec, now, now);
    }));
    return id;
  }
  function update(s: DirectorSession) {
    run(db => db.prepare('UPDATE v2_director_sessions SET title=?,model=?,params_json=?,updated_at=? WHERE session_id=?')
      .run(s.title, s.model, JSON.stringify(s.params), new Date().toISOString(), s.sessionId));
    return session(s.sessionId);
  }
  function remove(id: string) {
    run(db => db.prepare('DELETE FROM v2_director_sessions WHERE session_id=?').run(id));
  }
  function save(s: DirectorShot) {
    const now = new Date().toISOString();
    run(db => transaction(db, () => {
      db.prepare(`UPDATE v2_director_shots SET pose_id=?,pose_image_id=?,selected_asset_ids_json=?,lora_id=?,
        lora_strength=?,include_trigger_words=?,shot_script=?,job_type=?,ref2va_prompt=?,expand_trace_id=?,
        custom_trigger_words=?,ref2va_prompt_zh=?,ref2va_zh_dirty=?,translate_trace_id=?,
        seed=?,quality_preset=?,width=?,height=?,duration_sec=?,run_id=?,status=?,updated_at=? WHERE shot_id=?`)
        .run(s.poseId, s.poseImageId, JSON.stringify(s.selectedAssetIds), s.loraId, s.loraStrength,
          Number(s.includeTriggerWords), s.shotScript, s.jobType, s.ref2vaPrompt, s.expandTraceId,
          s.customTriggerWords, s.ref2vaPromptZh, Number(s.ref2vaZhDirty), s.translateTraceId, s.seed,
          s.qualityPreset, s.width, s.height, s.durationSec, s.runId, s.status, now, s.shotId);
      db.prepare('UPDATE v2_director_sessions SET updated_at=? WHERE session_id=?').run(now, s.sessionId);
    }));
    return shot(s.shotId);
  }
  function append(user: DirectorMessage, assistant: DirectorMessage) {
    run(db => transaction(db, () => {
      const insert = db.prepare('INSERT INTO v2_director_messages VALUES (?,?,?,?,?,?,?,?,?)');
      for (const m of [user, assistant]) insert.run(m.messageId, m.sessionId, m.role, m.content,
        m.pinnedPoseId, m.pinnedImageId, JSON.stringify(m.recommendations), m.traceId, m.createdAt);
      db.prepare('UPDATE v2_director_sessions SET updated_at=? WHERE session_id=?').run(assistant.createdAt, user.sessionId);
    }));
  }
  return { list, session, shot, shots, messages, create, update, remove, save, append };
}
