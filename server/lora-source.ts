import { createHash } from 'node:crypto';
import { digest, type LoraFile } from '../shared/lora.ts';

const api = 'https://huggingface.co/api/models/Sentinel7/h3';
export const encodedPath = (path: string) => path.split('/').map(encodeURIComponent).join('/').replaceAll("'", '%27');
export const fileId = (path: string, sha: string) => createHash('sha256').update(JSON.stringify([path, sha])).digest('hex');

function words(text = '') {
  return text.split(/[,，|]/).map(w => w.trim().replace(/^['"\x60]|['"\x60]$/g, '')).filter(w => w && !/^(?:none|n\/a)$/i.test(w));
}

function h3Section(original: string) {
  const sections = original.split(/^# /m).slice(1).map(s => s.split(/^## Description\b/im));
  const h3 = sections.filter(([header]) => /^\*\*Base Model\*\*:\s*MiniMax H3\s*$/im.test(header) &&
    /^\*\*Model Type\*\*:\s*LORA\s*$/im.test(header));
  return h3.length === 1 ? h3[0] : [''];
}

export function cardDescription(original: string) {
  return h3Section(original)[1]?.split(/^## /m)[0].trim() ?? '';
}

export function readCard(raw: string) {
  const original = raw.replaceAll('\r', '');
  const yaml = original.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
  const [section] = h3Section(original);
  const gallery: LoraFile['gallery'] = [];
  for (const match of section.matchAll(/<(video|img)\s[^>]*?\bsrc=["'](https:\/\/[^"']+)["']/gi)) {
    const url = URL.parse(match[2]);
    if (url && !url.username && !url.password && !url.port && ['image.civitai.com', 'huggingface.co'].includes(url.hostname)
      && (url.hostname !== 'huggingface.co' || url.pathname.startsWith('/Sentinel7/h3/resolve/'))) {
      gallery.push({ type: match[1].toLowerCase() === 'video' ? 'video' : 'img', url: url.href });
    }
    if (gallery.length >= 12) break;
  }
  const yamlTags = yaml.match(/^tags:[ \t]*(.*(?:\n[ \t]*- .*)*)/m)?.[1] ?? '';
  const tags = words(yamlTags.replace(/[[\]]/g, '').replace(/(?:^|\n)\s*-\s*/g, ','));
  return {
    title: section.split('\n')[0].trim(), original, compatible: !!section, gallery,
    license: yaml.match(/^license:[ \t]*(.*)$/m)?.[1]?.trim() ?? '',
    tags: [...new Set([...tags, ...words(section.match(/^\*\*Tags\*\*:[ \t]*(.*)$/im)?.[1])])],
    triggers: words(section.match(/^\*\*Trigger Words\*\*:[ \t]*(.*)$/im)?.[1]),
  };
}

async function read(url: string, request: typeof fetch, max: number, attempt = 0): Promise<string> {
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })
    .catch((error: unknown) => {
      if (attempt >= 4) throw error;
      return null;
    });
  if (!response || (attempt < 4 && (response.status === 429 || response.status >= 500))) {
    await response?.body?.cancel();
    const seconds = Math.min(120, Number(response?.headers.get('retry-after')) || 0);
    await new Promise(resolve => setTimeout(resolve, 1000 * Math.max(2 ** attempt, seconds)));
    return read(url, request, max, attempt + 1);
  }
  if (!response.ok || !response.body) throw Error('Source unavailable');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > max) throw Error('Metadata limit exceeded');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

type Sibling = { rfilename: string; size: number; lfs?: { sha256: string; size?: number } };

export async function importH3(request = fetch, currentRevision?: string) {
  const { sha } = JSON.parse(await read(api, request, 4_000_000));
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw Error('Invalid revision');
  if (currentRevision === sha) return [];
  const data = JSON.parse(await read(api + '/revision/' + sha + '?blobs=true', request, 8_000_000));
  const siblings: Sibling[] = data.siblings;
  if (data.sha !== sha || !Array.isArray(siblings) || siblings.length > 5000) throw Error('Invalid snapshot');
  const names = new Set<string>();
  const weights: LoraFile[] = [];
  for (const { rfilename: path, size, lfs } of siblings) {
    if (typeof path !== 'string' || path.length > 512 || /[\\\x00-\x1f]/.test(path) ||
        path.split('/').some(p => !p || p === '.' || p === '..') || names.has(path)) throw Error('Invalid path');
    names.add(path);
    if (!/\.safetensors$/i.test(path)) continue;
    if (!Number.isSafeInteger(size) || size < 1 || !lfs || typeof lfs.sha256 !== 'string' || !digest.test(lfs.sha256) ||
      (lfs.size !== undefined && lfs.size !== size)) throw Error('Invalid LFS metadata');
    const [model, version] = path.split('/');
    weights.push({ model, version, path, size, sha256: lfs.sha256, id: fileId(path, lfs.sha256), revision: sha, ...readCard('') });
  }
  if (!weights.length) throw Error('No weights');
  const cards = new Map<string, Promise<ReturnType<typeof readCard>>>();
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < weights.length) {
      const file = weights[next++];
      const dir = file.path.slice(0, file.path.lastIndexOf('/') + 1);
      const stem = file.path.slice(0, -12);
      const candidates = [...names].filter(n => n.startsWith(dir) && !n.slice(dir.length).includes('/') && /_README\.md$/i.test(n));
      const card = [stem + '_README.md', dir + 'README.md', dir + file.version + '_README.md'].find(n => names.has(n))
        ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (!card) continue;
      if (!cards.has(card)) cards.set(card, read('https://huggingface.co/Sentinel7/h3/raw/' + sha + '/' + encodedPath(card), request, 512_000).then(readCard));
      Object.assign(file, await cards.get(card));
    }
  }));
  return weights;
}
