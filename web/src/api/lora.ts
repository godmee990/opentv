import type { PodCheck, LeadRole, ShotConnection, LoraSuggestion, LoraSuggestionRequest, LoraCatalog, LoraDraftRequest, LoraDraftResult, LoraEntry, LoraTestTarget } from '@shared/lora';
import { ref2vaStatuses } from '@shared/lora';
import { apiFetch } from './transport';
import { ApiError } from './job-poll';

export async function loraLibrary(action?: 'sync' | 'install' | 'notes' | 'combo' | 'remove-result', body?: unknown): Promise<LoraCatalog> {
  const response = await apiFetch('/loras' + (action ? '/' + action : ''), action
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }
    : { cache: 'no-store' });
  if (!response.ok) throw new ApiError('LoRA', response.status);
  return response.json();
}

export async function checkRef2va() {
  try {
    const response = await apiFetch('/loras/ref2va', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000),
    });
    const result = response.ok && await response.json();
    return ref2vaStatuses.find(status => status === result?.status) ?? 'unreachable';
  } catch {
    return 'unreachable' as const;
  }
}

export async function connectPod(body: { login: string } | { ticket: string }): Promise<PodCheck> {
  const response = await apiFetch('/loras/connection', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(50000),
  });
  if (!response.ok) throw new ApiError('RunPod', response.status);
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

export async function checkShotConnection(signal: AbortSignal): Promise<ShotConnection> {
  const response = await apiFetch('/loras/draft/suggest/check', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  const result = await response.json();
  if (response.status === 409 && result.error === 'configure') return 'configure';
  return response.ok && result.status ? result.status : 'network';
}

export async function suggestShot(input: LoraSuggestionRequest, signal: AbortSignal): Promise<LoraSuggestion> {
  const response = await apiFetch('/loras/draft/suggest', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const result: LoraSuggestion = await response.json();
  if (response.ok && 'suggestion' in result) return result;
  return 'error' in result ? result : { error: 'network' };
}

export async function loadLead(role: LeadRole, signal: AbortSignal) {
  const response = await apiFetch('/loras/lead/' + role, { cache: 'no-store', signal });
  if (!response.ok) throw new ApiError('Load reference', response.status);
  if (response.status === 204) return;
  const blob = await response.blob();
  return new File([blob], decodeURIComponent(response.headers.get('X-Image-Name') || role), { type: blob.type });
}

export async function saveLead(role: LeadRole, file?: File) {
  const body = new FormData();
  if (file) body.set('image', file);
  const response = await apiFetch('/loras/lead/' + role, file ? { method: 'POST', body } : { method: 'DELETE' });
  if (!response.ok) throw new ApiError('Save reference', response.status);
}

export async function prepareLoraTest(body: FormData): Promise<LoraTestTarget> {
  const response = await apiFetch('/loras/prepare-test', { method: 'POST', body });
  if (!response.ok) throw new ApiError('LoRA test', response.status);
  return response.json();
}
