import type { LoraCatalog, LoraDraftRequest, LoraDraftResult, LoraEntry, LoraTestTarget } from '@shared/lora';
import { apiFetch } from './transport';
import { ApiError } from './job-poll';

export async function loraLibrary(action?: 'sync' | 'install' | 'notes' | 'combo' | 'remove-result', body?: unknown): Promise<LoraCatalog> {
  const response = await apiFetch('/loras' + (action ? '/' + action : ''), action
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }
    : { cache: 'no-store' });
  if (!response.ok) throw new ApiError('LoRA', response.status);
  return response.json();
}

export async function loraProgress(signal: AbortSignal): Promise<Pick<LoraEntry, 'id' | 'revision' | 'sha256' | 'progress'>[]> {
  const response = await apiFetch('/loras/progress', { cache: 'no-store', signal });
  if (!response.ok) throw new ApiError('LoRA progress', response.status);
  return response.json();
}

export async function generateLoraDraft(input: LoraDraftRequest, signal: AbortSignal): Promise<LoraDraftResult> {
  const response = await apiFetch('/loras/draft', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const result: LoraDraftResult = await response.json();
  if (response.ok && 'draft' in result) return result;
  return 'error' in result ? result : { error: 'network' };
}

export function matchesLora(file: LoraEntry, query: string) {
  if (!query.trim()) return true;
  const p = file.personal;
  const text = [file.title, file.path, file.installed, p?.name, p?.description, p?.tags, p?.example, p?.notes,
    ...file.tags, ...file.triggers].join(' ').normalize('NFKC').toLowerCase();
  return query.normalize('NFKC').trim().toLowerCase().split(/\s+/).every(word => text.includes(word));
}

export async function prepareLoraTest(body: FormData): Promise<LoraTestTarget> {
  const response = await apiFetch('/loras/prepare-test', { method: 'POST', body });
  if (!response.ok) throw new ApiError('LoRA test', response.status);
  return response.json();
}
