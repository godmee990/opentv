import type { ProviderService } from './providers/store.ts';
import { sectionKeys, templatesFor, validNote, validTemplate, type H3Settings, type H3Library, type Templates } from '../shared/h3-sections.ts';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import * as z from 'zod';
import script from './script-writer.json' with { type: 'json' };
import { shotSystem } from '../shared/lora.ts';
import { directorLimit, directorProfiles, presetLimit, presetNameKey, validPresetName, type PresetLibrary, type DirectorPrompts, type DirectorSettings } from '../shared/director-center.ts';

const direction = 'Direct a compact storyboard. Default to Chinese unless requested otherwise.';
const defaults: DirectorPrompts = { shot: shotSystem, general: direction, sensitive: direction };
const text = z.string().max(directorLimit).trim().min(1).refine(value => !value.includes('\0'));
const revision = z.number().int().nonnegative();

export const shotName = script.shotName;
const scriptDefaults = { general: script.general, sensitive: script.sensitive };
const file = '.director-center.json';
const scriptFile = '.director-scripts.json';
const schema = z.strictObject({ revision, prompts: z.strictObject({ shot: text, general: text, sensitive: text }) });
const scriptSchema = z.strictObject({ revision, prompts: z.strictObject({ general: text, sensitive: text }) });

function readDirectorFile<T>(root: string, filename: string, shape: z.ZodType<T>, fallback: T): T {
  if (!root) return fallback;
  try {
    return shape.parse(JSON.parse(readFileSync(join(root, filename), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return fallback;
  }
}

function persist(root: string, filename: string, saved: unknown) {
  mkdirSync(root, { recursive: true });
  const temp = join(root, filename + '.' + randomUUID());
  writeFileSync(temp, JSON.stringify(saved), { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temp, join(root, filename));
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

const profile = z.enum(directorProfiles);
const id = z.uuid();
const name = z.string().refine(validPresetName).transform(value => value.trim());
const prompt = text;

const change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), revision, profile, name, prompt }),
  z.strictObject({ action: z.literal('rename'), revision, profile, id, name }),
  z.strictObject({ action: z.literal('update'), revision, profile, id, prompt }),
  z.strictObject({ action: z.literal('delete'), revision, profile, id }),
]);
const library = z.strictObject({
  revision, items: z.array(z.strictObject({ profile, id, name, prompt })).max(presetLimit * directorProfiles.length),
}).refine(({ items }) => new Set(items.map(item => item.id)).size === items.length &&
  directorProfiles.every(key => items.filter(item => item.profile === key).length <= presetLimit) &&
  new Set(items.map(item => item.profile + ':' + presetNameKey(item.name))).size === items.length);

export function directorSettings(root: string): DirectorSettings {
  return { ...readDirectorFile(root, file, schema, { revision: 0, prompts: defaults }), defaults };
}

export function scriptSettings(root: string) {
  return { ...readDirectorFile(root, scriptFile, scriptSchema, { revision: 0, prompts: scriptDefaults }), defaults: scriptDefaults };
}

export function writerMessages(root: string, director: boolean,
  writing: { route: 'general' | 'sensitive'; guidance: string; prompt: string }, refNote = '') {
  const sensitive = writing.route === 'sensitive';
  return {
    prompt: director ? writing.prompt + refNote : script.lead + writing.prompt + (sensitive ? '' : script.format),
    systemPrompt: director ? directorSystem(root, writing.route, writing.guidance)
      : (root ? scriptSettings(root).prompts[writing.route] : script.system) + writing.guidance,
  };
}

export function directorSystem(root: string, route: 'general' | 'sensitive', guidance: string) {
  const instruction = directorSettings(root).prompts[route];
  const format = route === 'general'
    ? ' Return JSON with title, totalDurationSec, shots containing index, title, scene, camera, visualPrompt, motionPrompt, dialogue and durationSec.' : '';
  return instruction + format + guidance;
}

const sections = z.partialRecord(z.enum(sectionKeys), z.string().refine(validNote).transform(value => value.trim()));
const h3Schema = z.strictObject({ revision, profiles: z.strictObject({ normal: sections, sensitive: sections }) });
const h3File = '.director-h3.json';

const treatments = ['normal', 'sensitive'] as const;
const fields = z.record(z.enum(sectionKeys), z.string());
const templates = fields.refine(group =>
  sectionKeys.every(key => validTemplate(key, group[key])));
const templateEdit = z.strictObject({ revision, legacyRevision: revision.default(0), templates: z.strictObject({ normal: fields, sensitive: fields }) });
const templateFile = '.director-h3-templates.json';
const overrides = z.partialRecord(z.enum(sectionKeys), z.string()).refine(group =>
  sectionKeys.every(key => group[key] === undefined || validTemplate(key, group[key])));
const templateStore = z.strictObject({
  revision, base: h3Schema.shape.profiles, overrides: z.strictObject({ normal: overrides, sensitive: overrides }),
});
const h3LibraryFile = '.director-h3-presets.json';
const treatment = z.enum(treatments);
const h3Item = z.strictObject({ id, name, treatment, templates });
const h3Library = z.strictObject({ revision, items: z.array(h3Item).max(presetLimit * 2) });
const h3Change = z.union([
  z.strictObject({ revision, treatment, name, templates }),
  z.strictObject({ revision, treatment, remove: id }),
]);

function legacySettings(root: string): H3Settings {
  return readDirectorFile(root, h3File, h3Schema, { revision: 0, profiles: { normal: {}, sensitive: {} } });
}

export function h3Settings(root: string): H3Settings {
  const legacy = legacySettings(root);
  const saved = readDirectorFile(root, templateFile, templateStore.optional(), undefined);
  if (!saved) return legacy;
  for (const route of treatments) {
    const profile = legacy.profiles[route];
    const changes = saved.overrides[route];
    for (const key of sectionKeys) {
      if (profile[key] !== saved.base[route][key]) delete changes[key];
    }
    if (Object.keys(changes).length) profile.templates = changes;
  }
  return { revision: legacy.revision + saved.revision, legacyRevision: legacy.revision, profiles: legacy.profiles };
}

export function directorRoutes(root: string, providers?: Pick<ProviderService, 'getAgentProviderApiKey'>) {
  const app = new Hono<{ Variables: { body: unknown } }>();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.onError((_error, c) => c.json({ error: 'storage' }, 500));
  app.get('/', c => c.json(directorSettings(root)));
  app.get('/h3', c => c.json(h3Settings(root)));
  app.get('/scripts', c => c.json(scriptSettings(root)));
  app.post('*', bodyLimit({ maxSize: 160 * 1024, onError: c => c.json({ error: 'invalid' }, 413) }), async (c, next) => {
    if (c.req.header('Content-Type')?.split(';')[0] !== 'application/json') return c.json({ error: 'invalid' }, 415);
    try {
      c.set('body', await c.req.json());
    } catch {
      return c.json({ error: 'invalid' }, 400);
    }
    await next();
  });
  let running = false;
  if (providers) for (const path of ['/preview', '/generate']) {
    app.post(path, async c => {
      const generate = path === '/generate';
      if (generate && running) return c.json({ error: 'pending' }, 409);
      if (generate) running = true;
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60000)]);
      try {
        const { bench } = await import('./director-bench.ts');
        const result = await bench(root, providers, c.get('body'), generate, signal);
        signal.throwIfAborted();
        return c.json(result, 'error' in result ? 400 : 200);
      } catch (error) {
        if (signal.aborted || error instanceof Error && error.name === 'TimeoutError') return c.json({ error: 'timeout' }, 504);
        return c.json({ error: 'invalid' }, 400);
      } finally {
        if (generate) running = false;
      }
    });
  }
  for (const scripts of [false, true]) {
    const path = scripts ? '/scripts/presets' : '/presets';
    const presetsFile = scripts ? '.director-script-presets.json' : '.director-presets.json';
    const readLibrary = (): PresetLibrary => readDirectorFile(root, presetsFile, library, { revision: 0, items: [] });
    app.get(path, c => c.json(readLibrary()));
    app.post(path, c => {
      const parsed = change.safeParse(c.get('body'));
      if (!parsed.success) return c.json({ error: 'invalid' }, 400);
      const edit = parsed.data;
      if (scripts && edit.profile === 'shot') return c.json({ error: 'invalid' }, 400);
      const current = readLibrary();
      if (current.revision !== edit.revision) return c.json({ error: 'conflict' }, 409);
      const { items } = current;
      if (edit.action === 'create') {
        if (items.filter(item => item.profile === edit.profile).length >= presetLimit) return c.json({ error: 'limit' }, 400);
        items.push({ id: randomUUID(), profile: edit.profile, name: edit.name, prompt: edit.prompt });
      } else {
        const index = items.findIndex(item => item.profile === edit.profile && item.id === edit.id);
        if (index < 0) return c.json({ error: 'missing' }, 404);
        if (edit.action === 'delete') items.splice(index, 1);
        else if (edit.action === 'rename') items[index].name = edit.name;
        else items[index].prompt = edit.prompt;
      }
      const next = library.safeParse({ revision: current.revision + 1, items });
      if (!next.success) return c.json({ error: 'duplicate' }, 400);
      persist(root, presetsFile, next.data);
      return c.json(next.data);
    });
  }
  const readH3Library = (): H3Library => readDirectorFile(root, h3LibraryFile, h3Library, { revision: 0, items: [] });
  app.get('/h3/presets', c => c.json(readH3Library()));
  app.post('/h3/presets', c => {
    const edit = h3Change.safeParse(c.get('body')).data;
    if (!edit) return c.json({ error: 'invalid' }, 400);
    const current = readH3Library();
    if (edit.revision !== current.revision) return c.json({ error: 'conflict' }, 409);
    const group = current.items.filter(item => item.treatment === edit.treatment);
    if ('remove' in edit) {
      const found = group.find(item => item.id === edit.remove);
      if (!found) return c.json({ error: 'missing' }, 404);
      current.items.splice(current.items.indexOf(found), 1);
    } else {
      if (group.length >= presetLimit) return c.json({ error: 'limit' }, 400);
      if (group.some(item => presetNameKey(item.name) === presetNameKey(edit.name))) return c.json({ error: 'duplicate' }, 400);
      current.items.push({ id: randomUUID(), name: edit.name, treatment: edit.treatment, templates: edit.templates });
    }
    current.revision++;
    persist(root, h3LibraryFile, current);
    return c.json(current);
  });
  app.post('/h3', c => {
    const edit = templateEdit.safeParse(c.get('body')).data;
    if (edit) {
      const legacy = legacySettings(root);
      if (edit.legacyRevision !== legacy.revision || edit.revision !== h3Settings(root).revision) return c.json({ error: 'conflict' }, 409);
      const changes: Record<typeof treatments[number], Partial<Templates>> = { normal: {}, sensitive: {} };
      for (const route of treatments) {
        const original = templatesFor(legacy.profiles[route]);
        for (const key of sectionKeys) {
          const value = edit.templates[route][key];
          if (value === original[key]) continue;
          if (!validTemplate(key, value)) return c.json({ error: 'invalid' }, 400);
          changes[route][key] = value;
        }
      }
      persist(root, templateFile, { revision: edit.revision - legacy.revision + 1, base: legacy.profiles, overrides: changes });
      return c.json(h3Settings(root));
    }
    const body = h3Schema.safeParse(c.get('body'));
    if (!body.success) return c.json({ error: 'invalid' }, 400);
    const { revision, profiles } = body.data;
    const current = legacySettings(root);
    if (revision !== current.revision || revision !== h3Settings(root).revision) return c.json({ error: 'conflict' }, 409);
    for (const route of treatments) {
      const group = templatesFor(profiles[route]);
      if (sectionKeys.some(key => profiles[route][key] !== current.profiles[route][key] && !validTemplate(key, group[key]))) {
        return c.json({ error: 'invalid' }, 400);
      }
    }
    const saved = { revision: revision + 1, profiles };
    persist(root, h3File, saved);
    return c.json(saved);
  });
  app.post('/scripts', c => {
    const body = scriptSchema.safeParse(c.get('body'));
    if (!body.success) return c.json({ error: 'invalid' }, 400);
    const { revision, prompts } = body.data;
    if (revision !== scriptSettings(root).revision) return c.json({ error: 'conflict' }, 409);
    const saved = { revision: revision + 1, prompts };
    persist(root, scriptFile, saved);
    return c.json({ ...saved, defaults: scriptDefaults });
  });
  app.post('/', c => {
    const body = schema.safeParse(c.get('body'));
    if (!body.success) return c.json({ error: 'invalid' }, 400);
    const { revision, prompts } = body.data;
    if (revision !== directorSettings(root).revision) return c.json({ error: 'conflict' }, 409);
    const saved = { revision: revision + 1, prompts };
    persist(root, file, saved);
    return c.json({ ...saved, defaults });
  });
  return app;
}
