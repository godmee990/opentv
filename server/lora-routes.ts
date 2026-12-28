import { ref2vaStatus } from './providers/local-ref2va.ts';
import { leadRoles, hashedName, safeName, type LoraFile, type LoraProgress } from '../shared/lora.ts';
import { bodyLimit } from 'hono/body-limit';
import type { ProjectStore } from './projects/store.ts';
import { Hono } from 'hono';
import { draftRoutes } from './lora-draft.ts';
import type { ProviderService } from './providers/store.ts';
import { binding, getPod, verifyWeight, podConnection, podStatus, checkConnection } from './lora-pod.ts';
import { fileId, importH3, readCard } from './lora-source.ts';
import { database, catalog, checkStack, clearInstall, recordInstall, removeResult, saveCombo, saveNotes, syncFiles } from './lora-library.ts';

type InstallJob = Pick<LoraFile, 'id' | 'revision' | 'sha256'> & { target: string; basename: string; progress: LoraProgress };

export function loraRoutes(providers: Pick<ProviderService, 'configPath' | 'listProviders' | 'getAgentProviderApiKey'>, storage: string | ProjectStore, desktop: boolean,
  source?: () => Promise<LoraFile[]>, install = verifyWeight, check = checkConnection) {
  const root = typeof storage === 'string' ? storage : storage.projectsRoot;
  const app = new Hono();
  if (desktop) app.route('/draft', draftRoutes(providers, root));
  else app.post('/draft', c => c.json({ error: 'Desktop session required' }, 403));
  let syncing = false;
  const pod = async () => getPod(providers.configPath, await providers.listProviders(), root);
  const jobs = new Map<string, InstallJob>();
  const key = (target: string, file: LoraFile) => [target, file.id, file.revision, file.sha256].join(':');
  const library = async () => {
    if (!desktop) return { ...catalog(root), podReady: false };
    const state = await podStatus(providers.configPath, await providers.listProviders(), root);
    if (!state.pod) return { ...catalog(root), podReady: false, podIssue: state.error };
    const target = state.pod;
    const result = catalog(root, binding(target));
    for (const file of result.files) file.progress = jobs.get(key(binding(target), file))?.progress;
    return { ...result, podReady: true };
  };
  app.onError((_, c) => c.json({ error: 'LoRA operation failed' }, 400));
  app.get('/', async c => c.json(await library()));
  if (desktop) app.get('/progress', async c => {
    const target = binding(await pod());
    c.header('Cache-Control', 'no-store');
    return c.json([...jobs.values()].filter(job => job.target === target).map(({ id, revision, sha256, progress }) =>
      ({ id, revision, sha256, progress })));
  });
  if (desktop) {
    app.post('/ref2va', async c => {
      c.header('Cache-Control', 'no-store');
      const provider = (await providers.listProviders()).find(p => p.id === 'local-minimax-h3');
      return c.json({ status: await ref2vaStatus(provider) });
    });
    const connect = podConnection(providers.configPath, root, () => providers.listProviders(), check);
    app.post('/connection', bodyLimit({ maxSize: 1024 }), async c => {
      c.header('Cache-Control', 'no-store');
      return c.json(await connect(await c.req.json()));
    });
    app.get('/lead/:role', c => {
      const role = leadRoles.find(value => value === c.req.param('role'));
      if (!role) return c.notFound();
      c.header('Cache-Control', 'no-store');
      const row = database(root, db => db.prepare('SELECT * FROM quick_leads WHERE role=?').get(role));
      if (!row) return c.body(null, 204);
      c.header('X-Image-Name', encodeURIComponent(String(row.name)));
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Content-Type', 'image/' + (row.ext === 'jpg' ? 'jpeg' : row.ext));
      return c.body(new Uint8Array(row.image as Uint8Array));
    });
    app.post('/lead/:role', bodyLimit({ maxSize: 21 * 1024 * 1024 }), async c => {
      const role = leadRoles.find(value => value === c.req.param('role'));
      if (!role) return c.notFound();
      const { readLeadImage } = await import('./lora-test.ts');
      const form = await c.req.formData();
      if (form.getAll('image').length !== 1) return c.json({ error: 'Expected one image' }, 400);
      const { name, ext, buffer } = await readLeadImage(form.get('image'));
      database(root, db => db.prepare('INSERT OR REPLACE INTO quick_leads VALUES(?,?,?,?)').run(role, name, ext, buffer));
      return c.body(null, 204);
    });
    app.delete('/lead/:role', c => {
      const role = leadRoles.find(value => value === c.req.param('role'));
      if (!role) return c.notFound();
      database(root, db => db.prepare('DELETE FROM quick_leads WHERE role=?').run(role));
      return c.body(null, 204);
    });
  }
  app.post('/prepare-test', bodyLimit({ maxSize: 41 * 1024 * 1024 }), async c => {
    if (!desktop || typeof storage === 'string') return c.json({ error: 'Desktop session required' }, 403);
    const { prepareLoraTest } = await import('./lora-test.ts');
    return c.json(await prepareLoraTest(storage, await library(), await c.req.formData()));
  });
  app.post('/sync', async c => {
    if (syncing) return c.json({ error: 'Sync in progress' }, 409);
    syncing = true;
    try {
      const files = await (source ? source() : importH3(fetch, catalog(root).files.find(f => f.available && f.revision !== 'local')?.revision));
      if (files.length) syncFiles(root, files);
      return c.json(await library());
    } finally {
      syncing = false;
    }
  });
  app.post('/notes', async c => {
    const { id, revision, personal } = await c.req.json<{ id: string; revision: string; personal: Record<string, unknown> }>();
    if (!revision) return c.json({ error: 'Check source' }, 409);
    saveNotes(root, id, personal, revision);
    return c.json(await library());
  });
  app.post('/remove-result', async c => {
    const { id, revision, take } = await c.req.json<Record<string, unknown>>();
    if (typeof id !== 'string' || typeof revision !== 'string' || typeof take !== 'string' || !take) {
      return c.json({ error: 'Invalid result' }, 400);
    }
    const status = removeResult(root, id, take, revision);
    if (status !== 200) return c.json({ error: 'Refresh results' }, status);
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
    const { id, revision, name, size, sha256, approveH3, verifyOnly } = await c.req.json<{ id?: string; revision?: string; name?: string; size: number; sha256?: string; verifyOnly?: boolean; approveH3?: boolean }>();
    const destination = binding(target);
    const { files } = catalog(root, destination);
    const file = id ? files.find(f => f.id === id && f.available && f.revision === revision) :
      approveH3 === true && typeof name === 'string' && typeof sha256 === 'string' ? {
        ...readCard(''), model: 'local', version: name, revision: 'local', title: name, compatible: true,
        path: name, size, sha256, id: fileId('local:' + name, sha256),
      } : undefined;
    if (!file?.compatible) return c.json({ error: 'Check source' }, 409);
    const basename = file.path.split('/').at(-1)!;
    const existing = 'installed' in file ? file.installed : undefined;
    const alias = file.revision !== 'local' && existing === hashedName(file) && basename !== existing && safeName.test(basename);
    const token = key(destination, file);
    if ([...jobs.values()].some(job => job.target === destination && job.progress.phase !== 'failed' &&
        (job.sha256 === file.sha256 || job.id === file.id || job.basename.toLowerCase() === basename.toLowerCase()))) return c.json({ error: 'Already installing' }, 409);
    const job: InstallJob = { target: destination, basename, id: file.id, revision: file.revision, sha256: file.sha256,
      progress: { phase: 'connecting' } };
    if (files.some(f => f.id !== file.id && [f.installed, f.legacyName].some(n =>
      n?.toLowerCase() === basename.toLowerCase() && (n !== basename || f.sha256 !== file.sha256 || f.size !== file.size)))) {
      job.progress = { phase: 'failed', at: 'checking' };
      if (id) jobs.set(token, job);
      return c.json({ error: 'Filename conflict' }, 409);
    }
    if (verifyOnly && !existing && file.revision !== 'local') return c.json({ error: 'Refresh installation' }, 409);
    jobs.set(token, job);
    try {
      const installed = await install(target, file, undefined, undefined, existing, undefined, state => { job.progress = state; }, alias);
      if (destination !== binding(await pod())) throw Error('Destination changed');
      recordInstall(root, destination, file, installed);
      jobs.delete(token);
    } catch (error) {
      if (existing && !alias) clearInstall(root, destination, file.id);
      if (!id) jobs.delete(token);
      else if (job.progress.phase !== 'failed') job.progress = { phase: 'failed', at: job.progress.phase };
      throw error;
    }
    return c.json(await library());
  });
  return app;
}
