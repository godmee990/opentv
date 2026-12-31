import { refreshRoles } from './catalog-role.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ratings, roles, orderAssets, type Lora, type LoraRun, type ReferenceAsset } from '../../shared/v2/lab.ts';
import { auditStore } from './llm-audit-store.ts';

export const review = z.object({ rating: z.enum(ratings).nullable(), notes: z.string() });
export const strength = z.number().min(-2).max(2);
const params = z.object({
  strength, width: z.int().positive(), height: z.int().positive(), durationSec: z.number().positive(),
  steps: z.int().positive(), cfg: z.number(), samplePrompt: z.string(),
}).partial();
export const loraInput = review.extend({
  fileName: z.string().min(1).refine(name => !!name.trim()), displayName: z.string().trim().min(1),
  baseModel: z.string(), civitaiModelId: z.string(), civitaiVersionId: z.string(),
  usageGuide: z.string(), recommendedParams: params, downloadUrl: z.string(), sourceUrl: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), fileSizeBytes: z.int().positive(),
  examples: z.array(params.extend({
    id: z.string(), mediaKind: z.enum(['image', 'video']), url: z.url({ protocol: /^https$/ }),
    thumbnailUrl: z.url({ protocol: /^https$/ }).optional(), prompt: z.string().optional(),
    negativePrompt: z.string().optional(), seed: z.int().optional(), notes: z.string().optional(),
  })),
  triggerWords: z.string(), defaultStrength: strength, category: z.string(), tags: z.array(z.string()),
}).partial();
export const assetInput = z.object({
  label: z.string().trim().min(1), notes: z.string().trim().max(2000).optional(), slotRole: z.enum(roles), enabledByDefault: z.boolean(), sortOrder: z.int(),
});

export function labStore(dir: string) {
  const { run } = auditStore(dir);
  function table<T>(name: string, record = 'record') {
    function get(id: string): T {
      const row = run(db => db.prepare('SELECT ' + record + ' AS record FROM ' + name + ' WHERE id=?').get(id));
      if (!row) throw new LabError('Record not found', 404);
      return JSON.parse(String(row.record));
    }
    function save(id: string, item: T) {
      run(db => db.prepare('INSERT INTO ' + name + '(id,record) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record')
        .run(id, JSON.stringify(item)));
      return item;
    }
    function list(where = '', ...args: string[]): T[] {
      return run(db => db.prepare('SELECT ' + record + ' AS record FROM ' + name + where + ' ORDER BY rowid DESC').all(...args)
        .map(row => JSON.parse(String(row.record))));
    }
    function remove(id: string) {
      run(db => db.prepare('DELETE FROM ' + name + ' WHERE id=?').run(id));
    }
    return { get, save, list, remove };
  }
  const catalog = table<Lora>('v2_loras', "json_set(record,'$.catalogRole',catalog_role)");
  const loras = {
    ...catalog,
    active: () => catalog.list(" WHERE catalog_role='lora'"),
    requireActive(id: string) {
      const item = catalog.get(id);
      if (item.catalogRole !== 'lora') throw new LabError('Excluded LoRA (' + item.catalogRole + '): ' + item.fileName);
      return item;
    },
    save(id: string, item: Lora) {
      run(db => {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('INSERT INTO v2_loras(id,record) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record')
          .run(id, JSON.stringify({ ...item, catalogRole: undefined }));
        refreshRoles(db, id);
        db.exec('COMMIT');
      });
      return catalog.get(id);
    },
  };
  const assets = table<ReferenceAsset>('v2_reference_assets');
  const runs = table<LoraRun>('v2_lora_runs');
  function upsert(input: z.infer<typeof loraInput>, id?: string) {
    const existing = id ? loras.get(id) : undefined;
    const fileName = input.fileName ?? existing?.fileName;
    if (!fileName) throw new LabError('Missing LoRA filename');
    const duplicate = loras.list(' WHERE fileName=?', fileName).at(0);
    if (duplicate && duplicate.id !== id) throw new LabError('Duplicate LoRA', 409);
    const old = existing;
    const now = new Date().toISOString();
    const item: Lora = {
      catalogRole: 'lora', id: randomUUID(), displayName: fileName, triggerWords: '', defaultStrength: 1, category: '',
      tags: [], rating: null, notes: '', createdAt: now, ...old, ...input, fileName, updatedAt: now,
      sourceStatus: old?.fileName === fileName ? old.sourceStatus : 'manual',
    };
    item.editedFields = [...new Set([...old?.editedFields ?? [], ...Object.keys(input)])];
    if (old?.fileName !== fileName) {
      item.installStatus = 'not_installed';
      item.installedFileName = undefined;
    }
    return loras.save(item.id, item);
  }
  function selected(ids: string[], extra: ReferenceAsset[] = []) {
    const items = orderAssets([...ids.map(assets.get), ...extra]);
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
  status: 400 | 403 | 404 | 409 | 502;
  constructor(message: string, status: LabError['status'] = 400) {
    super(message);
    this.status = status;
  }
}
