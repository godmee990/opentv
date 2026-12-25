import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ProductionChoice } from '../../shared/production.ts';

export interface SavedGrant extends ProductionChoice {
  project: string;
  reservedUsd: number;
  pending: boolean;
  version: string;
}

export class ProductionProfile {
  private file: string;

  constructor(configPath: string) {
    this.file = configPath + '.production.sqlite';
  }

  private use<T>(run: (db: DatabaseSync) => T) {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(this.file);
    try {
      db.exec('CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, version TEXT NOT NULL, payload TEXT NOT NULL)');
      return run(db);
    } finally {
      db.close();
    }
  }

  read(id: string): SavedGrant | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row = db.prepare('SELECT payload, version FROM grants WHERE id=?').get(id);
      if (!row) return;
      const saved = JSON.parse(String(row.payload)) as SavedGrant;
      if (saved.version !== row.version || typeof saved.pending !== 'boolean' || saved.remember !== true ||
          !Number.isFinite(saved.reservedUsd) || saved.reservedUsd < 0 || saved.reservedUsd > saved.budgetUsd) {
        throw Error('Invalid production grant. Revoke and authorize again.');
      }
      return saved;
    });
  }

  save(id: string, data: Omit<SavedGrant, 'version'>, previous?: string) {
    const version = randomUUID();
    const payload = JSON.stringify({ ...data, version });
    const result = this.use(db => previous
      ? db.prepare('UPDATE grants SET version=?, payload=? WHERE id=? AND version=?').run(version, payload, id, previous)
      : db.prepare('INSERT OR IGNORE INTO grants VALUES (?,?,?)').run(id, version, payload));
    if (result.changes !== 1) throw Error('Production authorization changed. Review again.');
    return version;
  }

  revoke(id?: string) {
    if (!existsSync(this.file)) return;
    this.use(db => id === undefined ? db.exec('DELETE FROM grants') : db.prepare('DELETE FROM grants WHERE id=?').run(id));
  }
}
