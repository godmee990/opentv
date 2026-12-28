import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PublicSettings, V2Settings } from '../../shared/v2/types.ts';

const defaults: V2Settings = {
  openrouter: {
    apiKey: '', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'google/gemini-3.5-flash',
    sensitiveModel: '', timeoutMs: 60_000, maxRetries: 1,
  },
  localH3: {
    bridgeUrl: 'http://127.0.0.1:8199', comfyUrl: 'https://k3zz17fthmdff4-8188.proxy.runpod.net',
    podId: 'k3zz17fthmdff4', networkVolumeId: 'q3gzmbb472', promptProvider: 'none',
    defaults: { width: 1280, height: 720, durationSec: 5, steps: 30, seed: -1, loraStrength: 1 },
  },
};

const endpoint = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}).transform(value => value.replace(/\/+$/, ''));
const positive = z.int().positive();
const schema = z.object({
  openrouter: z.object({
    apiKey: z.string().trim(), baseUrl: endpoint.refine(value => {
      const url = new URL(value);
      return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    }),
    defaultModel: z.string().trim().min(1), sensitiveModel: z.string().trim(),
    timeoutMs: positive.max(300_000), maxRetries: z.int().min(0).max(5),
  }),
  localH3: z.object({
    sshHost: z.string().optional(), sshUser: z.string().optional(), sshKeyPath: z.string().optional(),
    sshPort: positive.max(65535).optional(), remoteLorasDir: z.string().optional(),
    bridgeUrl: endpoint, comfyUrl: endpoint, podId: z.string(), networkVolumeId: z.string(),
    promptProvider: z.literal('none'),
    defaults: z.object({
      width: positive, height: positive, durationSec: z.number().positive(), steps: positive,
      seed: z.int(), loraStrength: z.number(),
    }),
  }),
});

const patchSchema = z.object({
  openrouter: schema.shape.openrouter.partial().optional(),
  localH3: schema.shape.localH3.partial().extend({
    defaults: schema.shape.localH3.shape.defaults.partial().optional(),
  }).optional(),
});

export function publicSettings({ openrouter, localH3 }: V2Settings): PublicSettings {
  const { apiKey, ...rest } = openrouter;
  return { localH3, openrouter: { ...rest, hasApiKey: !!apiKey, last4: apiKey.length > 4 ? apiKey.slice(-4) : '' } };
}

export function settingsStore(dir: string) {
  const file = join(dir, 'settings.json');
  function read(): V2Settings {
    return existsSync(file) ? schema.parse(JSON.parse(readFileSync(file, 'utf8'))) : structuredClone(defaults);
  }
  function update(input: unknown) {
    const patch = patchSchema.parse(input);
    const old = read();
    const openrouter = { ...old.openrouter, ...patch.openrouter };
    if (!patch.openrouter?.apiKey || /^[*•]{3,}/.test(openrouter.apiKey)) {
      openrouter.apiKey = old.openrouter.apiKey;
      if (openrouter.baseUrl !== old.openrouter.baseUrl && old.openrouter.apiKey) {
        throw new Error('Re-enter the key to change the endpoint');
      }
    }
    const localH3 = { ...old.localH3, ...patch.localH3,
      defaults: { ...old.localH3.defaults, ...patch.localH3?.defaults } };
    const next = schema.parse({ openrouter, localH3 });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = file + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    renameSync(tmp, file);
    return publicSettings(next);
  }
  return { read, update };
}
