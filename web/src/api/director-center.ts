import type { DirectorSettings, PresetChange, PresetLibrary } from '@shared/director-center';
import { ApiError } from './job-poll';
import { apiFetch } from './transport';

export async function loadDirectorSettings(signal: AbortSignal): Promise<DirectorSettings> {
  const response = await apiFetch('/director-center', { cache: 'no-store', signal });
  if (!response.ok) throw new Error('load');
  return response.json();
}

export async function saveDirectorSettings(input: Pick<DirectorSettings, 'revision' | 'prompts'>): Promise<DirectorSettings> {
  const response = await apiFetch('/director-center', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (!response.ok) throw new ApiError('Director settings', response.status);
  return response.json();
}

export async function directorPresets(change?: PresetChange, signal?: AbortSignal): Promise<PresetLibrary> {
  const response = await apiFetch('/director-center/presets', change ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
  } : { cache: 'no-store', signal });
  if (!response.ok) throw new ApiError('Director presets', response.status);
  return response.json();
}
