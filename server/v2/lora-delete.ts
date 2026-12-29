import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { protectedWeight, weightNames, type DeleteOptions, type PurgeResult } from '../../shared/v2/lora-delete.ts';
import type { SshBinding } from '../../shared/v2/types.ts';
import { labStore, LabError } from './lab-store.ts';
import { auditStore } from './llm-audit-store.ts';
import { runPod, binding } from './runpod.ts';

const options = z.object({ deleteRemote: z.boolean().default(true), deleteLocal: z.boolean().default(true) });

export function deleteRoutes(dir: string, target: () => SshBinding, downloading: (id: string) => boolean, execute = runPod) {
  const api = new Hono();
  const { loras } = labStore(dir);
  const deleting = new Set<string>();
  function rejected() {
    return loras.active().filter(item => item.rating === 'rejected' && !protectedWeight(item));
  }
  api.get('/rejected-preview', c => {
    const items = rejected().map(({ id, fileName, installStatus, fileSizeBytes }) => ({ id, fileName, installStatus, fileSizeBytes }));
    return c.json({ items, totalBytes: items.reduce((n, i) => n + (i.installStatus === 'installed' ? i.fileSizeBytes ?? 0 : 0), 0) });
  });
  async function remove(id: string, flags: DeleteOptions, purge = false) {
    const item = loras.get(id);
    if (!flags.deleteLocal && !flags.deleteRemote) throw new LabError('Choose a deletion target');
    if (protectedWeight(item)) throw new LabError('Protected system LoRA');
    if (purge && item.rating !== 'rejected') throw new LabError('Rating changed', 409);
    if (downloading(id) || deleting.has(id)) throw new LabError('LoRA busy', 409);
    const names = weightNames(item);
    if (names.some(name => !/^[\p{L}\p{N}_ +.-]+\.safetensors$/iu.test(name) || name.includes('..') || name.startsWith('.')))
      throw new LabError('Unsafe LoRA filename');
    const remoteDeleted = flags.deleteRemote && item.installStatus === 'installed';
    deleting.add(id);
    try {
      if (remoteDeleted) {
        const parsed = binding.safeParse(target());
        if (!parsed.success) throw new LabError('Configure the RunPod SSH binding before removing installed weights', 409);
        const config = parsed.data;
        if (item.installedVolumeId && item.installedVolumeId !== config.networkVolumeId) throw new LabError('Volume mismatch');
        await execute(config, undefined, undefined, undefined, names);
      }
      const current = loras.get(id);
      if (current.fileName !== item.fileName || (purge && current.rating !== 'rejected')) throw new LabError('LoRA changed', 409);
      if (flags.deleteLocal) {
        auditStore(dir).run(db => {
          db.exec('BEGIN IMMEDIATE');
          db.prepare('INSERT OR REPLACE INTO v2_deleted_loras VALUES (?,?,?,?,?,?)')
            .run(id, item.fileName, new Date().toISOString(), purge ? 'rejected' : 'manual', item.legacyId ?? null, JSON.stringify(names));
          db.prepare('DELETE FROM v2_loras WHERE id=?').run(id);
          db.exec('COMMIT');
        });
      } else if (remoteDeleted) {
        loras.save(id, { ...current, installStatus: 'not_installed', installedFileName: undefined, installedVolumeId: undefined });
      }
      return { deletedId: id, remoteDeleted };
    } finally {
      deleting.delete(id);
    }
  }
  async function single(c: Context) {
    const body = await c.req.text();
    return c.json(await remove(z.string().parse(c.req.param('id')), options.parse(body ? JSON.parse(body) : {})));
  }
  api.post('/:id/delete', single);
  api.delete('/:id', single);
  api.post('/purge-rejected', async c => {
    const flags = options.extend({ confirmed: z.literal(true), ids: z.array(z.string()).optional() }).parse(await c.req.json());
    const result: PurgeResult = { purgedCount: 0, remoteDeletedCount: 0, failed: [] };
    for (const { id, fileName } of rejected()) {
      if (flags.ids && !flags.ids.includes(id)) continue;
      try {
        const { remoteDeleted } = await remove(id, flags, true);
        if (remoteDeleted) result.remoteDeletedCount++;
        if (remoteDeleted || flags.deleteLocal) result.purgedCount++;
      } catch (error) {
        result.failed.push({ id, fileName, error: error instanceof LabError ? error.message : 'Cannot delete LoRA' });
      }
    }
    return c.json(result);
  });
  return { api, deleting };
}
