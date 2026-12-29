import { outputSize, qualityKeys } from '../../shared/v2/quality.ts';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PublicSettings, V2Settings } from '../../shared/v2/types.ts';

const defaults: V2Settings = {
  civitai: { apiKey: '' },
  openrouter: {
    apiKey: '', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'google/gemini-3.5-flash',
    sensitiveModel: '', timeoutMs: 60_000, maxRetries: 1,
  },
  localH3: {
    bridgeUrl: 'http://127.0.0.1:8199', comfyUrl: 'https://k3zz17fthmdff4-8188.proxy.runpod.net',
    podId: 'k3zz17fthmdff4', networkVolumeId: 'q3gzmbb472', promptProvider: 'none',
    defaults: { ...outputSize(), durationSec: 15, steps: 30, seed: -1, loraStrength: 1 },
  },
};

const endpoint = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}).transform(value => value.replace(/\/+$/, ''));
const positive = z.int().positive();
const schema = z.object({
  civitai: z.object({ apiKey: z.string().trim() }).default(defaults.civitai),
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
    bridgeUrl: endpoint, comfyUrl: endpoint, podId: z.string().regex(/^[a-z0-9]+$/i), networkVolumeId: z.string().regex(/^[a-z0-9-]+$/i),
    promptProvider: z.literal('none'),
    defaults: z.object({
      qualityPreset: z.enum(qualityKeys).default('fast'), width: positive, height: positive, durationSec: z.int().min(1).max(15), steps: positive,
      seed: z.int(), loraStrength: z.number(),
    }),
  }),
});

const patchSchema = z.object({
  civitai: z.object({ apiKey: z.string().trim().optional(), clearApiKey: z.boolean().optional() }).optional(),
  openrouter: schema.shape.openrouter.partial().optional(),
  localH3: schema.shape.localH3.partial().extend({
    defaults: schema.shape.localH3.shape.defaults.partial().optional(),
  }).optional(),
});

function mask(apiKey: string) {
  return { hasApiKey: !!apiKey, last4: apiKey.length > 4 ? apiKey.slice(-4) : '' };
}

export function publicSettings({ civitai, openrouter, localH3 }: V2Settings): PublicSettings {
  const { apiKey, ...rest } = openrouter;
  return { localH3, civitai: mask(civitai.apiKey), openrouter: { ...rest, ...mask(apiKey) } };
}

function saveJson(file: string, value: unknown) {
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, file);
}

export function settingsStore(dir: string) {
  function parse(value: unknown) {
    const settings = schema.parse(value);
    const output = settings.localH3.defaults;
    Object.assign(output, outputSize(output.qualityPreset));
    return settings;
  }
  const file = join(dir, 'settings.json');
  function read(): V2Settings {
    return existsSync(file) ? parse(JSON.parse(readFileSync(file, 'utf8'))) : structuredClone(defaults);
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
    const target = patch.localH3;
    const proxy = /^https:\/\/([a-z0-9]+)-8188\.proxy\.runpod\.net$/;
    const urlPod = proxy.exec(localH3.comfyUrl)?.[1];
    if (urlPod && localH3.comfyUrl !== old.localH3.comfyUrl) localH3.podId = urlPod;
    else if (urlPod && target?.podId && target.podId !== old.localH3.podId) {
      localH3.comfyUrl = 'https://' + target.podId + '-8188.proxy.runpod.net';
    } else if (urlPod) localH3.podId = urlPod;
    const key = patch.civitai?.apiKey;
    const apiKey = patch.civitai?.clearApiKey ? '' : key && !/^[*?]{3,}/.test(key) ? key : old.civitai.apiKey;
    const next = parse({ openrouter, localH3, civitai: { apiKey } });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (target && (target.podId || target.comfyUrl || target.networkVolumeId)) {
      const binding = join(dir, 'lora-runpod.json');
      const previous = existsSync(binding) ? JSON.parse(readFileSync(binding, 'utf8').replace(/^\uFEFF/, '')) : {};
      saveJson(binding, { ...previous, pod: localH3.podId, volume: localH3.networkVolumeId });
    }
    saveJson(file, next);
    return publicSettings(next);
  }
  return { read, update };
}
