import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ratings, roles, orderAssets, type Lora, type LoraRun, type ReferenceAsset } from '../../shared/v2/lab.ts';
import { auditStore } from './llm-audit-store.ts';

export const review = z.object({ rating: z.enum(ratings).nullable(), notes: z.string() });
export const strength = z.number().min(-2).max(2);
export const loraInput = review.extend({
  fileName: z.string().min(1).refine(name => !!name.trim()), displayName: z.string().trim().min(1),
  triggerWords: z.string(), defaultStrength: strength, category: z.string(), tags: z.array(z.string()),
}).partial();
export const assetInput = z.object({
  label: z.string(), slotRole: z.enum(roles), enabledByDefault: z.boolean(), sortOrder: z.int(),
});

export function labStore(dir: string) {
  const { run } = auditStore(dir);
  function table<T>(name: string) {
    function get(id: string): T {
      const row = run(db => db.prepare('SELECT record FROM ' + name + ' WHERE id=?').get(id));
      if (!row) throw new LabError('Record not found', 404);
      return JSON.parse(String(row.record));
    }
    function save(id: string, item: T) {
      run(db => db.prepare('INSERT INTO ' + name + '(id,record) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record')
        .run(id, JSON.stringify(item)));
      return item;
    }
    function list(where = '', ...args: string[]): T[] {
      return run(db => db.prepare('SELECT record FROM ' + name + where + ' ORDER BY rowid DESC').all(...args)
        .map(row => JSON.parse(String(row.record))));
    }
    function remove(id: string) {
      run(db => db.prepare('DELETE FROM ' + name + ' WHERE id=?').run(id));
    }
    return { get, save, list, remove };
  }
  const loras = table<Lora>('v2_loras');
  const assets = table<ReferenceAsset>('v2_reference_assets');
  const runs = table<LoraRun>('v2_lora_runs');
  function upsert(input: z.infer<typeof loraInput>, id?: string, sync = false) {
    const existing = id ? loras.get(id) : undefined;
    const fileName = input.fileName ?? existing?.fileName;
    if (!fileName) throw new LabError('Missing LoRA filename');
    const duplicate = loras.list(' WHERE fileName=?', fileName).at(0);
    if (!sync && duplicate && duplicate.id !== id) throw new LabError('Duplicate LoRA', 409);
    if (sync && duplicate?.sourceStatus === 'synced') return duplicate;
    const old = existing ?? duplicate;
    const now = new Date().toISOString();
    const item: Lora = {
      id: randomUUID(), displayName: fileName, triggerWords: '', defaultStrength: 1, category: '',
      tags: [], rating: null, notes: '', createdAt: now, ...old, ...input, fileName, updatedAt: now,
      sourceStatus: sync ? 'synced' : old?.fileName === fileName ? old.sourceStatus : 'manual',
    };
    return loras.save(item.id, item);
  }
  function selected(ids: string[]) {
    const items = orderAssets(ids.map(assets.get));
    const images = items.filter(asset => asset.mediaKind === 'image').length;
    if (images > 9 || items.length - images > 3 || new Set(ids).size !== ids.length ||
      items.reduce((total, item) => total + item.byteSize, 0) >= 256 * 1024 ** 2) {
      throw new LabError('Use up to 9 images and 3 videos under 256 MiB total');
    }
    return items;
  }
  return { loras, assets, runs, upsert, selected };
}

export class LabError extends Error {
  status: 400 | 404 | 409 | 502;
  constructor(message: string, status: LabError['status'] = 400) {
    super(message);
    this.status = status;
  }
}
