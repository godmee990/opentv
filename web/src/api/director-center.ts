import type { H3Change, H3Edit, H3Library, H3Settings } from '@shared/h3-sections';
import type { BenchInput, BenchResult, DirectorProfile, DirectorSettings, PresetChange, PresetLibrary } from '@shared/director-center';
import { ApiError } from './job-poll';
import { apiFetch, isApiMounted } from './transport';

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

export async function directorH3(settings?: H3Edit, signal?: AbortSignal): Promise<H3Settings> {
  const response = await apiFetch('/director-center/h3', settings ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings), signal,
  } : { cache: 'no-store', signal });
  if (!response.ok) throw new ApiError('H3 settings', response.status);
  return response.json();
}

export async function h3Presets(edit?: H3Change, signal?: AbortSignal): Promise<H3Library> {
  const response = await apiFetch('/director-center/h3/presets', edit ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(edit), signal,
  } : { cache: 'no-store', signal });
  if (!response.ok) throw new ApiError('H3 presets', response.status);
  return response.json();
}

export async function directorBench(input: BenchInput & { signature?: string }, generate: boolean, signal: AbortSignal): Promise<BenchResult> {
  const response = await apiFetch(generate ? '/director-center/generate' : '/director-center/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

export function localH3(signal: AbortSignal) {
  return isApiMounted() ? undefined : directorH3(undefined, signal);
}
