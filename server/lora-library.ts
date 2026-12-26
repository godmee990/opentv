import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { activeStack, hashedName, slotFor, type LoraCatalog, type LoraFile, type LoraEntry, type LoraResult, type LoraSlot } from '../shared/lora.ts';

export function database<T>(root: string, run: (db: DatabaseSync) => T) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(join(root, '.lora.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, source TEXT, available INTEGER, personal TEXT);
      CREATE TABLE IF NOT EXISTS installs (id TEXT, pod TEXT, name TEXT, PRIMARY KEY(id,pod));
      CREATE TABLE IF NOT EXISTS legacy_names (id TEXT, pod TEXT, name TEXT, PRIMARY KEY(id,pod));
      CREATE TABLE IF NOT EXISTS combos (name TEXT PRIMARY KEY, stack TEXT);
      CREATE TABLE IF NOT EXISTS results (id TEXT, take TEXT, result TEXT, PRIMARY KEY(id,take));
      CREATE TABLE IF NOT EXISTS quick_leads (role TEXT PRIMARY KEY, name TEXT, ext TEXT, image BLOB);
      CREATE TABLE IF NOT EXISTS quick_inputs (project TEXT PRIMARY KEY, prompt TEXT NOT NULL, auto_insert INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sync (source TEXT PRIMARY KEY, synced TEXT);
      BEGIN IMMEDIATE`);
    const value = run(db);
    db.exec('COMMIT');
    return value;
  } finally {
    db.close();
  }
}

function save(db: DatabaseSync, file: LoraFile) {
  db.prepare(`INSERT INTO files(id,source,available) VALUES (?,?,1)
    ON CONFLICT(id) DO UPDATE SET source=excluded.source,available=1`).run(file.id, JSON.stringify(file));
}

export function syncFiles(root: string, files: LoraFile[]) {
  database(root, db => {
    db.exec("UPDATE files SET available=0 WHERE json_extract(source,'$.revision')!='local'");
    for (const file of files) save(db, file);
    db.prepare("INSERT OR REPLACE INTO sync VALUES('h3',?)").run(new Date().toISOString());
  });
}

export function clearInstall(root: string, pod: string, id: string) {
  database(root, db => db.prepare(`DELETE FROM installs WHERE pod=? AND id=? AND NOT EXISTS
    (SELECT 1 FROM legacy_names l WHERE l.id=installs.id AND l.pod=installs.pod)`).run(pod, id));
}

export function recordInstall(root: string, pod: string, file: LoraFile, name: string) {
  database(root, db => {
    if (file.revision === 'local') save(db, file);
    else if (!db.prepare(`SELECT 1 FROM files WHERE id=? AND available AND json_extract(source, '$.revision')=?
      AND json_extract(source, '$.sha256')=? AND json_extract(source, '$.size')=? AND json_extract(source, '$.compatible')=1`)
      .get(file.id, file.revision, file.sha256, file.size)) {
      throw Error('Source changed');
    }
    const prior = db.prepare('SELECT name FROM installs WHERE id=? AND pod=?').get(file.id, pod);
    const legacy = prior?.name === hashedName(file) && prior.name !== name ? prior.name : undefined;
    for (const candidate of legacy ? [name, legacy] : [name]) {
      if (db.prepare(`SELECT 1 FROM (SELECT * FROM installs UNION ALL SELECT * FROM legacy_names)
        JOIN files USING(id) WHERE pod=? AND id<>? AND name=? COLLATE NOCASE AND
        (name<>? OR json_extract(source,'$.sha256') IS NOT ? OR json_extract(source,'$.size') IS NOT ?)`)
        .get(pod, file.id, candidate, candidate, file.sha256, file.size)) throw Error('Filename conflict');
    }
    if (legacy) db.prepare('INSERT OR REPLACE INTO legacy_names VALUES(?,?,?)').run(file.id, pod, legacy);
    db.prepare('INSERT OR REPLACE INTO installs VALUES(?,?,?)').run(file.id, pod, name);
  });
}

export function currentSource(root: string, id: string, revision: string): LoraFile | undefined {
  return database(root, db => {
    const row = db.prepare('SELECT source FROM files WHERE id=? AND available').get(id);
    if (!row) return;
    const file: LoraFile = JSON.parse(String(row.source));
    if (file.revision === revision && file.compatible) return file;
  });
}

export function catalog(root: string, pod = ''): LoraCatalog {
  return database(root, db => {
    const files = db.prepare(`SELECT source,personal,available,installs.name,legacy_names.name AS legacy FROM files LEFT JOIN installs
      ON files.id=installs.id AND installs.pod=? LEFT JOIN legacy_names ON installs.id=legacy_names.id AND installs.pod=legacy_names.pod ORDER BY available DESC, files.rowid`).all(pod);
    const results = new Map<string, LoraResult[]>();
    for (const row of db.prepare('SELECT * FROM results ORDER BY rowid DESC').all()) {
      const key = String(row.id);
      const list = results.get(key) ?? [];
      list.push(JSON.parse(String(row.result)));
      results.set(key, list);
    }
    return {
      synced: db.prepare('SELECT synced FROM sync').get()?.synced as string | undefined,
      files: files.map(row => {
        const source: LoraFile = JSON.parse(String(row.source));
        return { ...source, available: !!row.available, installed: row.name ? String(row.name) : undefined,
          legacyName: row.legacy ? String(row.legacy) : undefined, personal: row.personal ? JSON.parse(String(row.personal)) : undefined, results: results.get(source.id) ?? [] };
      }),
      combos: db.prepare('SELECT * FROM combos').all().map(row => ({ name: String(row.name), stack: JSON.parse(String(row.stack)) })),
    };
  });
}

export function saveNotes(root: string, id: string, input: Record<string, unknown>, revision?: string) {
  const { name, description, tags, example, notes, strength, favorite, grade, cover } = input;
  if (![name, description, tags, example, notes].every(v => typeof v === 'string' && v.length <= 10000) ||
      (cover !== undefined && typeof cover !== 'string') || typeof favorite !== 'boolean' || (grade !== undefined && (typeof grade !== 'string' || !['fair', 'good', 'excellent'].includes(grade))) ||
      (strength !== undefined && (typeof strength !== 'number' || !Number.isFinite(strength) || Math.abs(strength) > 2))) {
    throw Error('Invalid notes');
  }
  const json = JSON.stringify({ name, description, tags, example, notes, strength, favorite, grade, cover });
  database(root, db => {
    if (revision && cover !== undefined && !db.prepare('SELECT 1 FROM results WHERE id=? AND take=?').get(id, cover)) throw Error('Unknown cover');
    if (!db.prepare("UPDATE files SET personal=? WHERE id=? AND (? IS NULL OR json_extract(source,'$.revision')=?)")
      .run(json, id, revision ?? null, revision ?? null).changes) throw Error('Unknown file');
  });
}

export function saveCombo(root: string, name: string, stack: LoraSlot[]) {
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || !activeStack(stack).length) throw Error('Invalid combo');
  database(root, db => db.prepare('INSERT OR REPLACE INTO combos VALUES(?,?)').run(name.trim(), JSON.stringify(stack)));
}

export function checkStack(files: LoraEntry[], stack: LoraSlot[]) {
  return activeStack(stack).map(slot => {
    const file = files.find(f => f.id === slot.id);
    const saved = file && slotFor(file);
    if (!file || !saved || (saved.name !== slot.name && file.legacyName !== slot.name) || saved.revision !== slot.revision || saved.sha256 !== slot.sha256 ||
        JSON.stringify(saved.triggers) !== JSON.stringify(slot.triggers)) throw Error('Refresh LoRA selection');
    return { ...file, installed: slot.name };
  });
}

export function removeResult(root: string, id: string, take: string, revision: string) {
  return database(root, db => {
    if (!db.prepare("SELECT 1 FROM files WHERE id=? AND json_extract(source,'$.revision')=?").get(id, revision)) return 409;
    if (!db.prepare('DELETE FROM results WHERE id=? AND take=?').run(id, take).changes) return 404;
    db.prepare("UPDATE files SET personal=json_remove(personal,'$.cover') WHERE id=? AND json_extract(personal,'$.cover')=?")
      .run(id, take);
    return 200;
  });
}

export function recordResult(root: string, result: LoraResult) {
  database(root, db => {
    if (result.chosen) db.prepare(`UPDATE results SET result=json_remove(result,'$.chosen')
      WHERE json_extract(result,'$.project')=? AND json_extract(result,'$.node')=?`).run(result.project, result.node);
    const input = db.prepare('SELECT prompt,auto_insert FROM quick_inputs WHERE project=?').get(result.project);
    const snapshot = input ? { ...result, quick: { prompt: String(input.prompt), insert: !!input.auto_insert } } : result;
    for (const slot of result.render.stack) {
      if (result.chosen) {
        db.prepare('UPDATE results SET result=? WHERE id=? AND take=?').run(JSON.stringify(snapshot), slot.id, result.take);
        continue;
      }
      db.prepare('INSERT OR REPLACE INTO results VALUES(?,?,?)').run(slot.id, result.take, JSON.stringify(snapshot));
    }
  });
}
