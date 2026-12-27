import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import * as z from 'zod';
import { shotSystem } from '../shared/lora.ts';
import { directorLimit, type DirectorPrompts, type DirectorSettings } from '../shared/director-center.ts';

const direction = 'Direct a compact storyboard. Default to Chinese unless requested otherwise.';
const defaults: DirectorPrompts = { shot: shotSystem, general: direction, sensitive: direction };
const text = z.string().trim().min(1).max(directorLimit).refine(value => !value.includes('\0'));
const schema = z.strictObject({
  revision: z.number().int().nonnegative(),
  prompts: z.strictObject({ shot: text, general: text, sensitive: text }),
});
const file = '.director-center.json';

export function directorSettings(root: string): DirectorSettings {
  if (root) {
    try {
      const saved = schema.parse(JSON.parse(readFileSync(join(root, file), 'utf8')));
      return { ...saved, defaults };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return { revision: 0, prompts: defaults, defaults };
}

export function directorSystem(root: string, route: 'general' | 'sensitive', guidance: string) {
  const instruction = directorSettings(root).prompts[route];
  const format = route === 'general'
    ? ' Return JSON with title, totalDurationSec, shots containing index, title, scene, camera, visualPrompt, motionPrompt, dialogue and durationSec.' : '';
  return instruction + format + guidance;
}

export function directorRoutes(root: string) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.onError((_error, c) => c.json({ error: 'storage' }, 500));
  app.get('/', c => c.json(directorSettings(root)));
  app.post('/', bodyLimit({ maxSize: 160 * 1024 }), async c => {
    if (c.req.header('Content-Type')?.split(';')[0] !== 'application/json') return c.json({ error: 'invalid' }, 415);
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'invalid' }, 400);
    }
    const body = schema.safeParse(raw);
    if (!body.success) return c.json({ error: 'invalid' }, 400);
    const { revision, prompts } = body.data;
    if (revision !== directorSettings(root).revision) return c.json({ error: 'conflict' }, 409);
    mkdirSync(root, { recursive: true });
    const temp = join(root, file + '.' + randomUUID());
    const saved = { revision: revision + 1, prompts };
    writeFileSync(temp, JSON.stringify(saved), { flag: 'wx', mode: 0o600 });
    try {
      renameSync(temp, join(root, file));
    } catch (error) {
      unlinkSync(temp);
      throw error;
    }
    return c.json({ ...saved, defaults });
  });
  return app;
}
