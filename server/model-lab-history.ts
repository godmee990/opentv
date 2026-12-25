import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { LabTurn } from '../shared/model-lab.ts';

export function labHistory(root: string) {
  function withDatabase<T>(run: (db: DatabaseSync) => T) {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(join(root, '.model-lab.sqlite'));
    try {
      db.exec(`PRAGMA busy_timeout = 1500;
        CREATE TABLE IF NOT EXISTS turns (
          seq INTEGER PRIMARY KEY, session TEXT NOT NULL, updated INTEGER NOT NULL,
          question TEXT NOT NULL, answer TEXT NOT NULL, model TEXT NOT NULL, effort TEXT
        );
        CREATE INDEX IF NOT EXISTS session_turns ON turns(session, seq);
        CREATE TABLE IF NOT EXISTS removed_sessions (session TEXT PRIMARY KEY)`);
      if (!db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='status'").get()) {
        db.exec(`BEGIN IMMEDIATE;
          ALTER TABLE turns ADD COLUMN turnId TEXT;
          ALTER TABLE turns ADD COLUMN status TEXT NOT NULL DEFAULT 'stop';
          CREATE UNIQUE INDEX turn_ids ON turns(turnId);
          COMMIT`);
      }
      return run(db);
    } finally {
      db.close();
    }
  }

  return {
    writer(id: string, prior: number) {
      let inserted = false;
      return (turn: LabTurn) => withDatabase(db => {
        if (inserted) {
          return db.prepare('UPDATE turns SET answer=?, updated=?, status=? WHERE session=? AND turnId=?')
            .run(turn.answer, turn.updated, turn.status, id, turn.id).changes === 1;
        }
        inserted = db.prepare(`INSERT OR IGNORE INTO turns(session,updated,question,answer,model,effort,turnId,status)
          SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM turns WHERE session=?)=?
          AND NOT EXISTS (SELECT 1 FROM removed_sessions WHERE session=?)`)
          .run(id, turn.updated, turn.question, turn.answer, turn.model, turn.effort ?? null,
            turn.id, turn.status, id, prior, id).changes === 1;
        return inserted;
      });
    },
    search(query: string) {
      return withDatabase(db => db.prepare(`SELECT session AS id, substr(question,1,80) AS title, updatedAt AS updated, count, unfinished FROM turns
        JOIN (SELECT min(seq) AS first, max(updated) AS updatedAt, count(*) AS count, sum(status NOT IN ('stop','done')) AS unfinished
          FROM turns GROUP BY session HAVING ?='' OR max(instr(lower(question),lower(?)))>0
            OR max(instr(lower(answer),lower(?)))>0) ON seq=first ORDER BY updatedAt DESC, seq DESC`)
        .all(query, query, query));
    },
    read(id: string) {
      return withDatabase(db => db.prepare(`SELECT question,answer,model,effort,updated,status,
        coalesce(turnId, 'legacy-' || seq) AS id FROM turns WHERE session=? ORDER BY seq`).all(id));
    },
    remove(id: string) {
      withDatabase(db => {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('INSERT OR IGNORE INTO removed_sessions VALUES (?)').run(id);
        db.prepare('DELETE FROM turns WHERE session=?').run(id);
        db.exec('COMMIT');
      });
    },
  };
}
