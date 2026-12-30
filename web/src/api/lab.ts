import type { AuthorPrefs, JobStatus, PipelineMode, LoraQualityMetrics } from '@shared/v2/lora-quality';
import type { SshBinding } from '@shared/v2/types';
import type { PerformanceCard, CardFields, Transfer, Expansion, Lora, LoraRun, ReferenceAsset, Render, Review, Shot } from '@shared/v2/lab';
import { apiRequest as request } from './client';
import { apiUrl } from './transport';

const runs = '/v2/lora-test/runs';
const put = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body) });
const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });
export const lab = {
  cardStatus: () => request<JobStatus>('/v2/loras/extract-cards-status'),
  extractCards: () => request<JobStatus>('/v2/loras/extract-cards', post({ scope: 'curated' })),
  extractCard: (loraId: string, force: boolean) =>
    request<JobStatus & { performanceCard?: PerformanceCard }>('/v2/loras/extract-cards', post({ loraId, force })),
  saveCard: (id: string, fields: Partial<CardFields>) =>
    request<PerformanceCard>('/v2/loras/' + id + '/card', put(fields)),
  setFit: (id: string, pipelineFitOverride: PipelineMode | null) =>
    request<LoraQualityMetrics>('/v2/loras/' + id + '/pipeline-fit', put({ pipelineFitOverride })),
  quality: () => request<JobStatus>('/v2/loras/quality-status'),
  refresh: () => request<JobStatus>('/v2/loras/refresh-quality', post({ fetchCivitai: true })),
  authors: () => request<AuthorPrefs>('/v2/loras/author-prefs'),
  setAuthors: (prefs: AuthorPrefs) => request<AuthorPrefs>('/v2/loras/author-prefs', put(prefs)),
  example: (id: string, example: string) => apiUrl('/v2/loras/' + id + '/examples/' + encodeURIComponent(example)),
  binding: () => request<SshBinding>('/v2/h3/ssh'),
  check: (input: SshBinding) => request('/v2/h3/ssh/check', post(input)),
  bind: (input: SshBinding) => request<SshBinding>('/v2/h3/ssh', put(input)),
  install: (id: string) => request<Transfer>('/v2/loras/' + id + '/install', post({})),
  transfer: (id: string) => request<Transfer>('/v2/loras/' + id + '/install-status'),
  importUrl: (url: string) => request<Lora>('/v2/loras/import', post({ url })),
  profile: (id: string) => request<{ item: Lora; status: string; traceId: string }>('/v2/loras/' + id + '/generate-profile', post({})),
  expansion: (id: string) => request<{ requesting: boolean }>('/v2/lora-test/expand/' + id),
  excluded: () => request<{
    systemTurbo: { fileName: string }[]; incompatible: { fileName: string }[];
    counts: { systemTurbo: number; incompatible: number; total: number };
  }>('/v2/loras/excluded'),
  loras: () => request<Lora[]>('/v2/loras'),
  sync: () => request<{ count: number }>('/v2/loras/sync', post({})),
  save: (item: Partial<Lora>) => item.id ? request<Lora>('/v2/loras/' + item.id, put(item))
    : request<Lora>('/v2/loras', post(item)),
  assets: () => request<ReferenceAsset[]>('/v2/assets'),
  updateAsset: (id: string, patch: Pick<ReferenceAsset, 'label' | 'notes' | 'slotRole' | 'enabledByDefault'>) =>
    request<ReferenceAsset>('/v2/lora-test/assets/' + id, put(patch)),
  upload: (slotRole: ReferenceAsset['slotRole'], file: File, enabledByDefault = true) => {
    const body = new FormData();
    body.set('slotRole', slotRole);
    body.set('file', file);
    body.set('enabledByDefault', String(enabledByDefault));
    return request<ReferenceAsset>('/v2/assets', { method: 'POST', body });
  },
  file: (id: string) => apiUrl('/v2/assets/' + id + '/file'),
  remove: (id: string) => request('/v2/assets/' + id, { method: 'DELETE' }),
  expand: (input: Shot & { includeTriggerWords: boolean }, id: string) =>
    request<Expansion>('/v2/lora-test/expand', { ...post(input), headers: { 'X-Expansion-Id': id, 'Content-Type': 'application/json' } }),
  render: (input: Render) => request<LoraRun>('/v2/lora-test/render', post(input)),
  runs: (loraId: string) => request<LoraRun[]>(runs + '?loraId=' + encodeURIComponent(loraId)),
  run: (id: string) => request<LoraRun>(runs + '/' + id),
  deleteRun: (id: string) => request(runs + '/' + id, { method: 'DELETE' }),
  review: (id: string, input: Review) => request<LoraRun>(runs + '/' + id, put(input)),
  video: (url: string) => apiUrl(url),
};
