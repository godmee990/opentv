import type { Expansion, Lora, LoraRun, ReferenceAsset, Render, Review, Shot } from '@shared/v2/lab';
import { apiRequest as request } from './client';
import { apiUrl } from './transport';

const runs = '/v2/lora-test/runs';
const put = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body) });
const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });
export const lab = {
  loras: () => request<Lora[]>('/v2/loras'),
  sync: () => request<{ count: number }>('/v2/loras/sync', post({})),
  save: (item: Partial<Lora>) => item.id ? request<Lora>('/v2/loras/' + item.id, put(item))
    : request<Lora>('/v2/loras', post(item)),
  assets: () => request<ReferenceAsset[]>('/v2/assets'),
  upload: (slotRole: string, file: File) => {
    const body = new FormData();
    body.set('slotRole', slotRole);
    body.set('file', file);
    return request<ReferenceAsset>('/v2/assets', { method: 'POST', body });
  },
  file: (id: string) => apiUrl('/v2/assets/' + id + '/file'),
  remove: (id: string) => request('/v2/assets/' + id, { method: 'DELETE' }),
  expand: (input: Shot & { modelOverride: string }) => request<Expansion>('/v2/lora-test/expand', post(input)),
  render: (input: Render) => request<LoraRun>('/v2/lora-test/render', post(input)),
  runs: (loraId: string) => request<LoraRun[]>(runs + '?loraId=' + encodeURIComponent(loraId)),
  run: (id: string) => request<LoraRun>(runs + '/' + id),
  review: (id: string, input: Review) => request<LoraRun>(runs + '/' + id, put(input)),
  video: (url: string) => apiUrl(url),
};
