import type { LoraCatalog, LoraEntry } from '@shared/lora';
import { apiFetch } from './transport';
import { ApiError } from './job-poll';

export async function loraLibrary(action?: 'sync' | 'install' | 'notes' | 'combo', body?: unknown): Promise<LoraCatalog> {
  const response = await apiFetch('/loras' + (action ? '/' + action : ''), action
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }
    : { cache: 'no-store' });
  if (!response.ok) throw new ApiError('LoRA', response.status);
  return response.json();
}

export function matchesLora(file: LoraEntry, query: string) {
  return [file.title, file.path, file.personal?.name, file.personal?.description, file.personal?.tags,
    ...file.tags, ...file.triggers].join(' ').toLowerCase().includes(query.trim().toLowerCase());
}
