import { outputSize, type QualityPreset } from '../../shared/v2/quality.ts';
import { settingsStore } from './settings.ts';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { defaultBible, directorSlot, type DirectorMessage, type DirectorSession, type DirectorShot } from '../../shared/v2/director-studio.ts';
import { actionStore, transaction } from './action-store.ts';
import { LabError } from './lab-store.ts';
const numbered = /^(Session|\u4f1a\u8bdd) (\d+)$/;

function decode<T>(row?: Record<string, SQLOutputValue>): T {
  if (!row) throw new LabError('Director record not found', 404);
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key.replace(/_json$/, '').replace(/_(.)/g, (_, letter) => letter.toUpperCase()),
    key === 'story_bible_json' ? { ...defaultBible, ...JSON.parse(String(value)) } :
    key.endsWith('_json') ? JSON.parse(String(value)) : key === 'continuity_stale' || key === 'use_lora_card' || key === 'include_trigger_words' || key === 'ref2va_zh_dirty' ? !!value : value,
  ])) as T;
}

export function directorStore(dir: string) {
  const { run } = actionStore(dir);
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
    const sessions = new Set(db.prepare('PRAGMA table_info(v2_director_sessions)').all().map(row => row.name));
    for (const [name, type] of Object.entries({
      mode: "TEXT NOT NULL DEFAULT 'single'", story_bible_json: "TEXT NOT NULL DEFAULT '{}'",
      sequence_status: "TEXT NOT NULL DEFAULT 'idle'", sequence_error: 'TEXT', stitched_video_path: 'TEXT', stitched_updated_at: 'TEXT',
    })) {
      if (!sessions.has(name)) db.exec('ALTER TABLE v2_director_sessions ADD COLUMN ' + name + ' ' + type);
    }
    const columns = new Set(db.prepare('PRAGMA table_info(v2_director_shots)').all().map(row => row.name));
    for (const [name, type] of Object.entries({
      title: "TEXT NOT NULL DEFAULT ''", phase: "TEXT NOT NULL DEFAULT 'main_act'", transition_note: "TEXT NOT NULL DEFAULT ''",
      continuity_mode: "TEXT NOT NULL DEFAULT 'none'", continuity_frame_offset_sec: 'REAL NOT NULL DEFAULT 0.15',
      continuity_frame_path: 'TEXT', continuity_stale: 'INTEGER NOT NULL DEFAULT 0', polish_trace_id: 'TEXT', error: 'TEXT',
      use_lora_card: 'INTEGER DEFAULT 1', quality_preset: "TEXT DEFAULT 'fast'", custom_trigger_words: 'TEXT', ref2va_prompt_zh: "TEXT DEFAULT ''",
      ref2va_zh_dirty: 'INTEGER DEFAULT 0', translate_trace_id: 'TEXT',
    })) {
      if (!columns.has(name)) db.exec('ALTER TABLE v2_director_shots ADD COLUMN ' + name + ' ' + type);
    }
    const existing = db.prepare(`SELECT s.session_id, s.title, p.name_zh FROM v2_director_sessions s
      JOIN v2_director_shots h USING(session_id) JOIN v2_action_poses p USING(pose_id)
      WHERE s.mode='single' ORDER BY h.updated_at DESC`).all();
    const rename = db.prepare('UPDATE v2_director_sessions SET title=? WHERE session_id=? AND title=?');
    for (const row of existing) {
      if (numbered.test(String(row.title))) rename.run(row.name_zh, row.session_id, row.title);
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
      const prefix = numbered.exec(input.title)?.[1];
      let title = input.title;
      if (prefix) {
        const numbers = db.prepare('SELECT title FROM v2_director_sessions').all()
          .map(row => Number(numbered.exec(String(row.title))?.[2] ?? 0));
        title = prefix + ' ' + (Math.max(0, ...numbers) + 1);
      }
      db.prepare(`INSERT INTO v2_director_sessions(session_id,title,model,params_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?)`).run(id, title, input.model, JSON.stringify(input.params), now, now);
      db.prepare(`INSERT INTO v2_director_shots(shot_id,session_id,selected_asset_ids_json,include_trigger_words,
        quality_preset,width,height,duration_sec,created_at,updated_at) VALUES (?,?,?,1,?,?,?,?,?,?)`)
        .run(randomUUID(), id, JSON.stringify(assets), qualityPreset, width, height, durationSec, now, now);
    }));
    return id;
  }
  function update(s: DirectorSession) {
    run(db => writeSession(db, s));
    return session(s.sessionId);
  }
  function writeSession(db: DatabaseSync, s: DirectorSession) {
    db.prepare('UPDATE v2_director_sessions SET title=?,model=?,params_json=?,mode=?,story_bible_json=?,sequence_status=?,sequence_error=?,stitched_video_path=?,stitched_updated_at=?,updated_at=? WHERE session_id=?')
      .run(s.title, s.model, JSON.stringify(s.params), s.mode, JSON.stringify(s.storyBible), s.sequenceStatus,
        s.sequenceError, s.stitchedVideoPath, s.stitchedUpdatedAt, new Date().toISOString(), s.sessionId);
  }
  function setQuality(rows: DirectorShot[], preset: QualityPreset) {
    const { width, height } = outputSize(preset);
    const now = new Date().toISOString();
    run(db => transaction(db, () => {
      const update = db.prepare('UPDATE v2_director_shots SET quality_preset=?,width=?,height=?,updated_at=? WHERE shot_id=?');
      for (const row of rows) update.run(preset, width, height, now, row.shotId);
      db.prepare('UPDATE v2_director_sessions SET updated_at=? WHERE session_id=?').run(now, rows[0].sessionId);
    }));
  }
  function replaceShots(session: DirectorSession, rows: DirectorShot[]) {
    run(db => transaction(db, () => {
      db.prepare('UPDATE v2_director_shots SET shot_index=-shot_index WHERE session_id=?').run(session.sessionId);
      rows.forEach((s, index) => {
        db.prepare('INSERT INTO v2_director_shots(shot_id,session_id,shot_index,created_at,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(shot_id) DO UPDATE SET shot_index=excluded.shot_index')
          .run(s.shotId, session.sessionId, index + 1, s.createdAt, s.updatedAt);
        writeShot(db, s);
      });
      db.prepare('DELETE FROM v2_director_shots WHERE session_id=? AND shot_index<0').run(session.sessionId);
      writeSession(db, { ...session, stitchedVideoPath: null, stitchedUpdatedAt: null });
    }));
  }
  function remove(id: string) {
    run(db => db.prepare('DELETE FROM v2_director_sessions WHERE session_id=?').run(id));
  }
  function writeShot(db: DatabaseSync, s: DirectorShot) {
    db.prepare(`UPDATE v2_director_shots SET pose_id=?,pose_image_id=?,selected_asset_ids_json=?,lora_id=?,
      lora_strength=?,include_trigger_words=?,use_lora_card=?,shot_script=?,job_type=?,ref2va_prompt=?,expand_trace_id=?,
      custom_trigger_words=?,ref2va_prompt_zh=?,ref2va_zh_dirty=?,translate_trace_id=?,
      seed=?,quality_preset=?,width=?,height=?,duration_sec=?,run_id=?,status=?,updated_at=?,title=?,phase=?,transition_note=?,continuity_mode=?,continuity_frame_offset_sec=?,continuity_frame_path=?,continuity_stale=?,polish_trace_id=?,error=? WHERE shot_id=?`)
      .run(s.poseId, s.poseImageId, JSON.stringify(s.selectedAssetIds), s.loraId, s.loraStrength,
        Number(s.includeTriggerWords), Number(s.useLoraCard), s.shotScript, s.jobType, s.ref2vaPrompt, s.expandTraceId,
        s.customTriggerWords, s.ref2vaPromptZh, Number(s.ref2vaZhDirty), s.translateTraceId, s.seed,
        s.qualityPreset, s.width, s.height, s.durationSec, s.runId, s.status, new Date().toISOString(), s.title, s.phase,
        s.transitionNote, s.continuityMode, s.continuityFrameOffsetSec, s.continuityFramePath, Number(s.continuityStale),
        s.polishTraceId, s.error, s.shotId);
  }
  function save(s: DirectorShot, title?: string) {
    const now = new Date().toISOString();
    run(db => transaction(db, () => {
      writeShot(db, s);
      db.prepare('UPDATE v2_director_sessions SET updated_at=?, title=coalesce(?,title) WHERE session_id=?')
        .run(now, title ?? null, s.sessionId);
    }));
    return shot(s.shotId);
  }
  function append(user: DirectorMessage, assistant: DirectorMessage, title?: string) {
    run(db => transaction(db, () => {
      const insert = db.prepare('INSERT INTO v2_director_messages VALUES (?,?,?,?,?,?,?,?,?)');
      for (const m of [user, assistant]) insert.run(m.messageId, m.sessionId, m.role, m.content,
        m.pinnedPoseId, m.pinnedImageId, JSON.stringify(m.recommendations), m.traceId, m.createdAt);
      db.prepare('UPDATE v2_director_sessions SET updated_at=?, title=coalesce(?,title) WHERE session_id=?')
        .run(assistant.createdAt, title ?? null, user.sessionId);
    }));
  }
  return { list, session, shot, shots, messages, create, update, remove, save, append, setQuality, replaceShots };
}
