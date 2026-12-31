import { deleteRoutes } from './lora-delete.ts';
import { cardCatalog } from './card-store.ts';
import { join, relative, isAbsolute } from 'node:path';
import { realpath } from 'node:fs/promises';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { z } from 'zod';
import { catalogRoles, type Transfer } from '../../shared/v2/lab.ts';
import { settingsStore } from './settings.ts';
import { LabError, labStore, loraInput } from './lab-store.ts';
import { memberRequest } from './auth-gate.ts';
import { auditStore } from './llm-audit-store.ts';
import { callOpenRouter } from './llm-gateway.ts';
import { legacyBinding } from './catalog.ts';
import { binding, runPod, transfer } from './runpod.ts';
import { discover } from './h3-render.ts';

async function fromUrl(value: string, send: typeof fetch) {
  const url = new URL(z.url({ protocol: /^https$/ }).parse(value));
  if (url.username || url.password || url.searchParams.has('token')) throw new LabError('Use a public model URL');
  const model = /^\/models\/(\d+)/.exec(url.pathname)?.[1];
  const version = url.searchParams.get('modelVersionId') || /^\/api\/download\/models\/(\d+)/.exec(url.pathname)?.[1];
  if (['www.civitai.com', 'civitai.com'].includes(url.hostname) && (model || version)) {
    const path = version ? 'model-versions/' + z.string().regex(/^\d+$/).parse(version) : 'models/' + model;
    const response = await send('https://civitai.com/api/v1/' + path, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new LabError('Civitai lookup failed', 502);
    const data = await response.json();
    const item = version ? data : data.modelVersions?.[0];
    const weight = item?.files?.find((f: { name: string }) => /\.safetensors$/i.test(f.name));
    if (!weight) throw new LabError('Missing safetensors file');
    return { fileName: weight.name, baseModel: item.baseModel ?? undefined, displayName: data.model?.name || data.name, sourceUrl: url.href,
      downloadUrl: weight.downloadUrl, triggerWords: item.trainedWords?.join(', '), sha256: weight.hashes?.SHA256?.toLowerCase(),
      civitaiModelId: String(item.modelId ?? model), civitaiVersionId: String(item.id),
      examples: item.images?.map((image: { url: string; type: string; meta?: Record<string, unknown> }, i: number) => ({
        id: String(i), url: image.url, mediaKind: image.type === 'video' ? 'video' : 'image',
        prompt: image.meta?.prompt, negativePrompt: image.meta?.negativePrompt, steps: image.meta?.steps,
        seed: image.meta?.seed, cfg: image.meta?.cfgScale,
      })) };
  }
  return { fileName: decodeURIComponent(url.pathname.split('/').at(-1)!), downloadUrl: url.href, sourceUrl: url.href };
}

export function installRoutes(dir: string, configDir: string, send: typeof fetch, home?: string, execute = runPod) {
  const api = new Hono();
  const settings = settingsStore(dir);
  const { loras, upsert } = labStore(dir);
  const progress = new Map<string, Transfer>();
  api.get('/loras/excluded', c => {
    const rows = auditStore(dir).run(db => db.prepare(
      "SELECT fileName, catalog_role AS catalogRole FROM v2_loras WHERE catalog_role<>'lora' ORDER BY fileName"
    ).all());
    const systemTurbo = rows.filter(row => row.catalogRole === 'system_turbo');
    const incompatible = rows.filter(row => row.catalogRole === 'incompatible');
    return c.json({ systemTurbo, incompatible, counts: {
      systemTurbo: systemTurbo.length, incompatible: incompatible.length, total: rows.length,
    } });
  });
  api.get('/loras', c => {
    const { q, tag, rating } = c.req.query();
    const role = z.enum(catalogRoles).optional().parse(c.req.query('role'));
    const rows = role ? loras.list(' WHERE catalog_role=?', role)
      : c.req.query('includeExcluded') === '1' ? loras.list() : loras.active();
    const items = cardCatalog(dir, rows);
    for (const item of items) {
      if (progress.get(item.id)?.status === 'downloading') item.installStatus = 'downloading';
    }
    return c.json(items.filter(item => (!rating || item.rating === rating) && (!tag || item.tags.includes(tag))
      && (!q || [item.displayName, item.fileName, item.triggerWords, item.category, item.notes, ...item.tags]
        .some(value => value.toLowerCase().includes(q.toLowerCase())))));
  });
  function defaults() {
    const config = settings.read().localH3;
    const local = legacyBinding(configDir);
    const legacy = home && local.projectsRoot && !local.login ? legacyBinding(join(home, '.opentv')) : local;
    const match = legacy.pod === config.podId && legacy.volume === config.networkVolumeId;
    return { podId: config.podId, networkVolumeId: config.networkVolumeId, sshHost: config.sshHost ?? 'ssh.runpod.io',
      sshUser: config.sshUser ?? (match && legacy.login || ''), sshPort: config.sshPort ?? 22,
      sshKeyPath: config.sshKeyPath ?? (match && legacy.identity || ''),
      remoteLorasDir: config.remoteLorasDir ?? '/workspace/ComfyUI/models/loras' };
  }
  const removal = deleteRoutes(dir, defaults, id => progress.get(id)?.status === 'downloading', execute);
  api.route('/loras', removal.api);
  api.get('/loras/:id/examples/:example', async (c, next) => {
    const item = loras.requireActive(c.req.param('id'));
    const path = item.examples?.find(entry => entry.id === c.req.param('example'))?.localPath;
    if (!path || !/^lora-test-[\w-]+\/assets\/videos\/[\w.-]+\.mp4$/i.test(path)) throw new LabError('Unknown example', 404);
    const root = await realpath(legacyBinding(configDir).projectsRoot ?? configDir);
    const resolved = relative(root, await realpath(join(root, path)));
    if (resolved.startsWith('..') || isAbsolute(resolved)) throw new LabError('Unknown example', 404);
    c.header('X-Content-Type-Options', 'nosniff');
    return serveStatic({ root, path })(c, next);
  });
  api.get('/h3/ssh', c => c.json(defaults()));
  api.post('/h3/ssh/check', async c => {
    await execute(binding.parse({ ...defaults(), ...z.record(z.string(), z.unknown()).parse(await c.req.json()) }));
    return c.json({ checked: true });
  });
  api.put('/h3/ssh', async c => {
    const target = binding.parse(await c.req.json());
    await execute(target);
    settings.update({ localH3: target });
    return c.json(target);
  });
  api.post('/loras/import', async c => {
    const input = z.looseObject({ url: z.string().optional() }).parse(await c.req.json());
    const imported = input.url ? await fromUrl(input.url, send) : {};
    const saved = upsert(loraInput.parse({ ...imported, ...input }));
    auditStore(dir).run(db => db.prepare('DELETE FROM v2_deleted_loras WHERE file_name=? OR EXISTS (SELECT 1 FROM json_each(names) WHERE value=?)')
      .run(saved.fileName, saved.fileName));
    return c.json(cardCatalog(dir, [saved])[0]);
  });
  api.post('/loras/:id/generate-profile', async c => {
    const item = loras.requireActive(c.req.param('id'));
    const router = settings.read().openrouter;
    const result = await callOpenRouter(router, auditStore(dir), {
      entryPoint: 'lora.generate-profile', promptSlotId: 'v2.lora.profile', model: router.defaultModel,
      params: { maxTokens: 1000 }, messages: [
        { role: 'system', text: 'Write a concise Chinese LoRA usage guide with tips and one prompt example. Use only supplied facts.' },
        { role: 'user', text: [item.displayName, item.triggerWords, item.usageGuide, item.notes].join('\n') },
      ],
    }, send);
    const saved = result.status === 'ok' && result.rawResponse?.text ? upsert({ usageGuide: result.rawResponse.text }, item.id) : item;
    return c.json({ traceId: result.traceId, status: result.status, item: cardCatalog(dir, [saved])[0] });
  });
  function install(id: string) {
    if (memberRequest()) throw new LabError('Admin permission required', 403);
    const item = loras.requireActive(id);
    if (removal.deleting.has(item.id)) throw new LabError('LoRA busy', 409);
    const current = progress.get(item.id);
    if (current?.status === 'downloading') return current;
    if (!item.downloadUrl) throw new LabError('Missing download URL');
    const target = binding.parse(defaults());
    const config = settings.read().localH3;
    if (new URL(config.comfyUrl).hostname !== target.podId + '-8188.proxy.runpod.net') throw new LabError('Pod mismatch');
    const state: Transfer = { ...transfer(item), status: 'downloading', percent: 0, bytesDownloaded: 0 };
    progress.set(item.id, state);
    void execute(target, item, bytes => {
      state.bytesDownloaded = bytes;
      if (state.totalBytes) state.percent = Math.min(99, Math.floor(bytes * 100 / state.totalBytes));
    }).then(async installed => {
      if (installed) state.fileName = installed;
      state.verifying = true;
      if (!(await discover(config, send)).includes(state.fileName)) throw new LabError('Refresh ComfyUI models', 502);
      const row = loras.requireActive(item.id);
      loras.save(item.id, { ...row, installStatus: 'installed', installedVolumeId: target.networkVolumeId, installedFileName: state.fileName });
      state.status = 'installed';
      progress.delete(item.id);
    }).catch(error => {
      state.status = 'failed';
      state.error = error instanceof LabError ? error.message : 'RunPod download failed';
      const row = loras.active().find(candidate => candidate.id === item.id);
      if (row) loras.save(row.id, { ...row, installStatus: 'failed' });
    });
    return state;
  }
  api.post('/loras/:id/install', c => c.json(install(c.req.param('id')), 202));
  api.get('/loras/:id/install-status', c => {
    const item = loras.requireActive(c.req.param('id'));
    const current = progress.get(item.id);
    if (current?.status === 'failed' && item.installStatus === 'installed') progress.delete(item.id);
    return c.json(progress.get(item.id) ?? transfer(item));
  });
  return Object.assign(api, { install, downloadPercent: (id: string) => progress.get(id)?.percent });
}
