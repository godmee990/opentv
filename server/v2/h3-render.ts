import copy from '../../shared/v2/h3-image-copy.json' with { type: 'json' };
import { openAsBlob, readFileSync, existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { standaloneApiPrefix } from '../../shared/api-prefix.ts';
import type { ReferenceAsset, Lora, LoraRun, Render } from '../../shared/v2/lab.ts';
import type { V2Settings } from '../../shared/v2/types.ts';
import { stage, rendering } from './progress.ts';
import { LabError } from './lab-store.ts';

type H3 = V2Settings['localH3'];

export async function h3Request(send: typeof fetch, url: string, options: RequestInit) {
  const response = await send(url, options).catch(() => {
    options.signal?.throwIfAborted();
    throw new LabError(copy.runpodOffline, 502);
  });
  if (response.status === 502 || response.status === 503) throw new LabError(copy.runpodOffline, 502);
  return response;
}

export function bridgeUrl(config: H3) {
  const url = new URL(config.bridgeUrl);
  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') throw new LabError('Expected local H3 bridge on 127.0.0.1');
  return new URL('api/ref2va', url).href;
}

export async function bridge(config: H3, send: typeof fetch) {
  const res = await h3Request(send, bridgeUrl(config), { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new LabError(copy.runpodOffline, 502);
  const info = await res.json();
  if (info.origin !== new URL(config.comfyUrl).origin) throw new LabError('H3 origin mismatch', 502);
  return info;
}

export async function discover(config: H3, send: typeof fetch) {
  await bridge(config, send);
  return liveNames(config, send);
}

async function liveNames(config: H3, send: typeof fetch) {
  const res = await h3Request(send, config.comfyUrl + '/models/loras', { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new LabError('ComfyUI LoRA discovery failed', 502);
  return [...new Set(z.array(z.string().min(1)).parse(await res.json()))];
}

function approval(configDir: string, config: H3, name: string, item?: Lora) {
  const path = join(configDir, 'lora-runpod.json');
  const missing = new LabError('H3 requires a reviewed LoRA installed on this volume', 409);
  if (!existsSync(path)) throw missing;
  const pod = JSON.parse(readFileSync(path, 'utf8'));
  const volume = config.networkVolumeId || pod.volume;
  if (!volume || !pod.projectsRoot) throw missing;
  const db = new DatabaseSync(join(pod.projectsRoot, '.lora.sqlite'), { readOnly: true });
  try {
    const aliases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_names'").get();
    const rows = db.prepare(`SELECT DISTINCT i.id, f.source FROM installs i JOIN files f USING(id)
      WHERE f.available=1 AND (i.pod=$pod OR substr(i.pod, -length($volume)-1)='/' || $volume)
      AND (i.name=$name OR $name='h3-' || json_extract(f.source,'$.sha256') || '.safetensors'
        ${aliases ? `OR EXISTS (SELECT 1 FROM legacy_names l WHERE l.id=i.id AND l.name=$name
          AND substr(l.pod, -length($volume)-1)='/' || $volume)` : ''})`)
      .all({ $name: name, $pod: config.podId + '/' + volume, $volume: volume });
    const matches = rows.filter(row => !item?.legacyId || row.id === item.legacyId);
    if (!rows.length && item?.installStatus === 'installed' && (item.installedVolumeId ?? pod.volume) === volume) {
      const files = db.prepare(`SELECT id, source, ${aliases ? `EXISTS (SELECT 1 FROM legacy_names l
        WHERE l.id=files.id AND l.name=$name AND substr(l.pod, -length($volume)-1)='/' || $volume)` : '0'} AS alias
        FROM files WHERE available=1 AND NOT EXISTS (SELECT 1 FROM installs WHERE id=files.id)`);
      const candidates = aliases ? files.all({ $name: name, $volume: volume }) : files.all();
      for (const row of candidates) {
        if (item.legacyId && row.id !== item.legacyId) continue;
        const source = JSON.parse(String(row.source));
        if (item.sha256 && source.sha256 !== item.sha256) continue;
        if (row.alias || source.path?.split('/').at(-1) === name || name === 'h3-' + source.sha256 + '.safetensors') {
          matches.push(row);
        }
      }
    }
    if (matches.length !== 1) throw missing;
    const [row] = matches;
    const { compatible, sha256, revision } = JSON.parse(String(row.source));
    if (compatible !== true || !/^[a-f0-9]{64}$/.test(sha256) || (item?.sha256 && item.sha256 !== sha256)
      || !(typeof revision === 'string' ? revision.trim() : Number.isSafeInteger(revision) && revision > 0)) throw missing;
    return { id: row.id, sha256, revision, ...(!rows.length && { installedVolumeId: volume }) };
  } finally {
    db.close();
  }
}

export function h3Summary(input: Render, assets: ReferenceAsset[], name: string) {
  const { width, height, durationSec: duration, seed } = input;
  return {
    ...(input.h3Mode === 'fl2va' && { mode: input.h3Mode }),
    prompt_provider: 'none', prompt: input.finalPrompt,
    settings: { width, height, duration, seed, steps: input.steps, cfg: input.cfg },
    loras: name ? [{ name, strength: input.loraStrength }] : [],
    references_json: { references: assets.map((asset, i) => ({
      kind: asset.mediaKind, file: 'ref-' + i + extname(asset.fileName),
      ...(asset.mediaKind === 'video' && { use_soundtrack: true }),
    })) },
  };
}

export async function submission(config: H3, configDir: string, dir: string, send: typeof fetch,
  payload: ReturnType<typeof h3Summary>, assets: ReferenceAsset[], item?: Lora) {
  const info = await bridge(config, send);
  if (payload.mode === 'fl2va' && info.capabilities?.fl2va !== true) {
    throw new LabError('Local 8199 bridge does not support FL2VA yet; restart 8199 bridge', 502);
  }
  const form = new FormData();
  const loras = payload.loras.map(lora => info.digestReview
    ? { ...lora, ...approval(configDir, config, lora.name, item) } : lora);
  if (info.digestReview && loras.length) {
    const names = await liveNames(config, send);
    if (loras.some(lora => !names.includes(lora.name))) throw new LabError('LoRA not installed on ComfyUI', 409);
  }
  for (const [key, value] of Object.entries({ ...payload, loras })) {
    form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
  for (const [i, asset] of assets.entries()) {
    const file = payload.references_json.references[i].file;
    form.set(file, await openAsBlob(join(dir, asset.storagePath), { type: asset.mimeType }), file);
  }
  return form;
}

export async function renderStep(config: H3, dir: string, send: typeof fetch, run: LoraRun, body?: FormData, publish?: () => void) {
  const url = bridgeUrl(config) + '/' + run.runId;
  const options = { redirect: 'error' as const, signal: AbortSignal.timeout(300000) };
  const res = await h3Request(send, url, { ...options, method: body ? 'POST' : 'GET', body });
  const data = await res.json();
  if (!res.ok || data.id !== run.runId || typeof data.prompt_id !== 'string') {
    throw new LabError('H3 HTTP ' + res.status + (data.error ? ' · ' + String(data.error).slice(0, 200) : ''), 502);
  }
  run.h3JobId = data.prompt_id;
  if (res.status === 202) {
    return rendering(run, data, config.comfyUrl, send);
  }
  if (data.url !== new URL(url).pathname + '/result.mp4') throw new LabError('Invalid H3 result URL', 502);
  stage(run, 'downloading');
  publish?.();
  const video = await h3Request(send, url + '/result.mp4', options);
  if (!video.ok) throw new LabError('Cannot download H3 result', 502);
  const bytes = Buffer.from(await video.arrayBuffer());
  if (bytes.toString('ascii', 4, 8) !== 'ftyp') throw new LabError('Invalid H3 MP4', 502);
  await mkdir(join(dir, 'videos'), { recursive: true });
  const output = join('videos', run.runId + '.mp4');
  await writeFile(join(dir, output), bytes);
  run.outputVideoPath = output;
  run.outputVideoUrl = standaloneApiPrefix + '/v2/lora-test/runs/' + run.runId + '/video';
  run.status = 'succeeded';
  stage(run, 'succeeded');
}
