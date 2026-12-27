import type { DirectorProfile, DirectorSettings, PresetChange, PresetLibrary } from '@shared/director-center';
import { ApiError } from './job-poll';
import { apiFetch } from './transport';

export async function loadDirectorSettings<K extends DirectorProfile>(signal: AbortSignal, scripts: boolean): Promise<DirectorSettings<K>> {
  const response = await apiFetch(scripts ? '/director-center/scripts' : '/director-center', { cache: 'no-store', signal });
  if (!response.ok) throw new Error('load');
  return response.json();
}

export async function saveDirectorSettings<K extends DirectorProfile>(input: Pick<DirectorSettings<K>, 'revision' | 'prompts'>, scripts: boolean): Promise<DirectorSettings<K>> {
  const response = await apiFetch(scripts ? '/director-center/scripts' : '/director-center', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (!response.ok) throw new ApiError('Director settings', response.status);
  return response.json();
}

export async function directorPresets(scripts: boolean, change?: PresetChange, signal?: AbortSignal): Promise<PresetLibrary> {
  const response = await apiFetch(scripts ? '/director-center/scripts/presets' : '/director-center/presets', change ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
  } : { cache: 'no-store', signal });
  if (!response.ok) throw new ApiError('Director presets', response.status);
  return response.json();
}
