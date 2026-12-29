import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Lora, Example } from '../../shared/v2/lab.ts';
import type { V2Settings } from '../../shared/v2/types.ts';
import { auditStore } from './llm-audit-store.ts';
import { refreshRoles } from './catalog-role.ts';
import { labStore } from './lab-store.ts';

type Source = {
  path: string; title: string; size: number; sha256: string; revision: string; model: string; version: string;
  triggers?: string[]; tags?: string[]; original?: string; compatible: boolean;
  gallery?: (Partial<Example> & { type: string; url: string })[];
};

export function legacyBinding(dir: string) {
  const path = join(dir, 'lora-runpod.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) : {};
}

export function legacy(configDir: string) {
  const root = legacyBinding(configDir).projectsRoot ?? configDir;
  const path = join(root, '.lora.sqlite');
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
    const byId = (name: string, id: string) => tables.has(name)
      ? db.prepare('SELECT * FROM ' + name + ' WHERE id=?').all(id) : [];
    return db.prepare('SELECT * FROM files').all().map(row => {
      const id = String(row.id);
      const source: Source = JSON.parse(String(row.source));
      const personal = JSON.parse(String(row.personal ?? 'null')) ?? {};
      const installs = byId('installs', id);
      const aliases = byId('legacy_names', id);
      const results = byId('results', id);
      const names = [...installs, ...aliases].map(r => String(r.name));
      names.push('h3-' + source.sha256 + '.safetensors');
      return { id, source, sourceJson: row.source, personal, names, results, raw: JSON.stringify({ row, installs, aliases, results }) };
    });
  } finally {
    db.close();
  }
}

function metadata(entry: ReturnType<typeof legacy>[number], config: V2Settings['localH3']) {
  const { source: s, personal: p, names, id } = entry;
  const originalFileName = s.path.split('/').at(-1)!;
  const downloadUrl = s.compatible && /^[a-f0-9]{40}$/.test(s.revision)
    ? 'https://huggingface.co/Sentinel7/h3/resolve/' + s.revision + '/' + s.path.split('/').map(encodeURIComponent).join('/')
    : undefined;
  const { width, height, durationSec, steps, loraStrength } = config.defaults;
  const description = s.original?.split('## Description')[1]?.split(/\n---\s*\nAuthor:/)[0].trim();
  const samplePrompt = p.example || s.triggers?.join(', ') || '';
  const examples: Example[] = (s.gallery ?? []).map((item, i) => ({
    ...item, id: item.id ?? id + '-' + i, mediaKind: item.type === 'video' ? 'video' : 'image',
  }));
  for (const row of entry.results) {
    const { asset, render, project, take } = JSON.parse(String(row.result));
    if (!asset?.relativePath || !render || asset.kind !== 'video') continue;
    examples.unshift({ id: take, mediaKind: 'video', url: '', localPath: project + '/' + asset.relativePath,
      width: asset.width, height: asset.height, durationSec: asset.durationSec, seed: render.seed,
      strength: render.stack?.find((slot: { id: string }) => slot.id === id)?.strength, prompt: render.prompt });
  }
  return {
    legacyId: id, originalFileName, legacyFileNames: [...new Set(names)], sha256: s.sha256, fileSizeBytes: s.size,
    triggerWords: s.triggers?.join(', ') ?? '', displayName: p.name || s.title || originalFileName,
    usageGuide: [p.description, p.notes, p.example, description].filter(Boolean).join('\n\n') ||
      s.title || '', downloadUrl,
    tags: [...new Set<string>([...s.tags ?? [], ...(p.tags || '').split(/[,，]/).map((v: string) => v.trim()).filter(Boolean)])],
    recommendedParams: { width, height, durationSec, steps, strength: p.strength ?? loraStrength, samplePrompt },
    examples, civitaiModelId: s.model, civitaiVersionId: s.version,
    sourceUrl: s.model ? 'https://civitai.com/models/' + s.model + '?modelVersionId=' + s.version : undefined,
  };
}

export function syncCatalog(dir: string, configDir: string, config: V2Settings['localH3'], live: string[]) {
  const deleted = auditStore(dir).run(db => db.prepare('SELECT * FROM v2_deleted_loras').all());
  const ids = new Set(deleted.map(row => row.legacy_id));
  const blocked = new Set<string>(deleted.flatMap(row => [row.file_name, ...JSON.parse(String(row.names))]));
  const entries = legacy(configDir).filter(entry => {
    const names = [entry.source.path.split('/').at(-1)!, ...entry.names];
    if (!ids.has(entry.id) && !names.some(name => blocked.has(name))) return true;
    for (const name of names) blocked.add(name);
    return false;
  });
  live = live.filter(name => !blocked.has(name));
  const items = labStore(dir).loras.list();
  const files = new Map(items.map(item => [item.fileName, item]));
  const previous = new Map(items.map(item => [item.legacyId, item]));
  const installed = new Set(live);
  const now = new Date().toISOString();
  function make(fileName: string): Lora {
    return { catalogRole: 'lora', id: randomUUID(), fileName, displayName: fileName, rating: null, notes: '', triggerWords: '', tags: [],
      category: '', defaultStrength: 1, createdAt: now, updatedAt: now, sourceStatus: 'synced' };
  }
  const represented = new Set<string>();
  for (const entry of entries) {
    const data = metadata(entry, config);
    const names = [data.originalFileName, ...entry.names];
    const match = names.find(name => installed.has(name));
    const old = previous.get(entry.id) ?? names.map(name => files.get(name)).find(row => row && !row.legacyId);
    const key = old?.fileName ?? (files.has(data.originalFileName) ? entry.source.path : data.originalFileName);
    const row = old ?? make(key);
    const edited = new Set(row.editedFields ?? []);
    if (old && !old.legacyId) {
      if (old.displayName !== old.fileName) edited.add('displayName');
      if (old.triggerWords) edited.add('triggerWords');
      if (old.tags.length) edited.add('tags');
    }
    for (const [field, value] of Object.entries(data)) {
      if (!edited.has(field)) Object.assign(row, { [field]: value });
    }
    row.editedFields = [...edited];
    if (match) represented.add(match);
    files.set(key, row);
  }
  for (const row of files.values()) {
    if (row.installedFileName) represented.add(row.installedFileName);
  }
  for (const name of live) if (!files.has(name) && !represented.has(name)) files.set(name, make(name));
  return auditStore(dir).run(db => {
    db.exec('BEGIN IMMEDIATE');
    const raw = db.prepare('INSERT OR REPLACE INTO v2_legacy_loras(id,record) VALUES (?,?)');
    for (const entry of entries) raw.run(entry.id, entry.raw);
    const save = db.prepare('INSERT INTO v2_loras(id,record) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record');
    let count = 0;
    for (const row of files.values()) {
      const name = [row.installedFileName, row.fileName, row.originalFileName, ...row.legacyFileNames ?? []].find(n => n && installed.has(n));
      if (name) {
        count++;
        row.sourceStatus = 'synced';
        row.installStatus = 'installed';
        row.installedVolumeId = config.networkVolumeId;
      } else if (row.installStatus !== 'failed') row.installStatus = 'not_installed';
      row.installedFileName = name;
      save.run(row.id, JSON.stringify({ ...row, catalogRole: undefined }));
    }
    refreshRoles(db);
    db.exec('COMMIT');
    return { count: files.size, installed: count, legacy: entries.length };
  });
}
