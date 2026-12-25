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
        CREATE INDEX IF NOT EXISTS session_turns ON turns(session, seq)`);
      return run(db);
    } finally {
      db.close();
    }
  }

  return {
    append(id: string, turn: LabTurn, prior: number) {
      return withDatabase(db => db.prepare(`INSERT INTO turns(session,updated,question,answer,model,effort)
        SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM turns WHERE session=?)=?`)
        .run(id, Date.now(), turn.question, turn.answer, turn.model, turn.effort ?? null, id, prior).changes === 1);
    },
    search(query: string) {
      return withDatabase(db => db.prepare(`SELECT session AS id, substr(question,1,80) AS title, updatedAt AS updated, count FROM turns
        JOIN (SELECT min(seq) AS first, max(updated) AS updatedAt, count(*) AS count
          FROM turns GROUP BY session HAVING ?='' OR max(instr(lower(question),lower(?)))>0
            OR max(instr(lower(answer),lower(?)))>0) ON seq=first ORDER BY updatedAt DESC, seq DESC`)
        .all(query, query, query));
    },
    read(id: string) {
      return withDatabase(db => db.prepare('SELECT question,answer,model,effort FROM turns WHERE session=? ORDER BY seq').all(id));
    },
    remove(id: string) {
      withDatabase(db => db.prepare('DELETE FROM turns WHERE session=?').run(id));
    },
  };
}
