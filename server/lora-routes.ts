import { Hono } from 'hono';
import { draftRoutes } from './lora-draft.ts';
import type { ProviderService } from './providers/store.ts';
import { binding, getPod, verifyWeight, type Pod } from './lora-pod.ts';
import { fileId, importH3, readCard } from './lora-source.ts';
import { catalog, checkStack, recordInstall, saveCombo, saveNotes, syncFiles } from './lora-library.ts';

export function loraRoutes(providers: Pick<ProviderService, 'configPath' | 'listProviders' | 'getAgentProviderApiKey'>, root: string, desktop: boolean,
  source = () => importH3(fetch, catalog(root).files.find(f => f.available && f.revision !== 'local')?.revision), install = verifyWeight) {
  const app = new Hono();
  if (desktop) app.route('/draft', draftRoutes(providers, root));
  else app.post('/draft', c => c.json({ error: 'Desktop session required' }, 403));
  let syncing = false;
  const pod = async () => getPod(providers.configPath, await providers.listProviders(), root);
  const library = async () => {
    if (!desktop) return { ...catalog(root), podReady: false };
    let target: Pod;
    try {
      target = await pod();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { ...catalog(root), podReady: false };
    }
    return { ...catalog(root, binding(target)), podReady: true };
  };
  app.onError((_, c) => c.json({ error: 'LoRA operation failed' }, 400));
  app.get('/', async c => c.json(await library()));
  app.post('/sync', async c => {
    if (syncing) return c.json({ error: 'Sync in progress' }, 409);
    syncing = true;
    try {
      const files = await source();
      if (files.length) syncFiles(root, files);
      return c.json(await library());
    } finally {
      syncing = false;
    }
  });
  app.post('/notes', async c => {
    const { id, personal } = await c.req.json<{ id: string; personal: Record<string, unknown> }>();
    saveNotes(root, id, personal);
    return c.json(await library());
  });
  app.post('/combo', async c => {
    const { name, stack } = await c.req.json<{ name: string; stack: import('../shared/lora.ts').LoraSlot[] }>();
    checkStack((await library()).files, stack);
    saveCombo(root, name, stack);
    return c.json(await library());
  });
  app.post('/install', async c => {
    if (!desktop) return c.json({ error: 'Desktop session required' }, 403);
    const target = await pod();
    const { id, revision, name, size, sha256, approveH3 } = await c.req.json<{ id?: string; revision?: string; name?: string; size: number; sha256?: string; approveH3?: boolean }>();
    const file = id ? catalog(root).files.find(f => f.id === id && f.available && f.revision === revision) :
      approveH3 === true && typeof name === 'string' && typeof sha256 === 'string' ? {
        ...readCard(''), model: 'local', version: name, revision: 'local', title: name, compatible: true,
        path: name, size, sha256, id: fileId('local:' + name, sha256),
      } : undefined;
    if (!file) return c.json({ error: 'Check source' }, 409);
    const installed = await install(target, file, undefined, undefined, undefined, c.req.raw.signal);
    if (binding(target) !== binding(await pod())) throw Error('Destination changed');
    recordInstall(root, binding(target), file, installed);
    return c.json(await library());
  });
  return app;
}
