import type { JobStatus } from '@shared/v2/lora-quality';
import type { ActionPose, ActionProgress, Translation } from '@shared/v2/actions';
import type { ReferenceAsset } from '@shared/v2/lab';
import { apiRequest } from './client';
import { apiUrl } from './transport';

const root = '/v2/actions/';
const pose = (id: string) => root + 'poses/' + encodeURIComponent(id);
const post = (data = {}) => ({ method: 'POST', body: JSON.stringify(data) });
export const actions = {
  counts: () => apiRequest<{ loras: number; actions: number }>(root + 'library-counts'),
  status: () => apiRequest<JobStatus>(root + 'rerank-status'),
  rerank: (poseId?: string) => apiRequest<JobStatus>(root + 'rerank-loras', post({ poseId })),
  gaps: () => apiRequest<ActionPose[]>(root + 'gaps'),
  list: () => apiRequest<ActionPose[]>(root + 'poses'),
  progress: () => apiRequest<ActionProgress>(root + 'progress'),
  start: (task: 'crawl' | 'enrich' | 'stop', poseId?: string) => apiRequest<ActionProgress>(root + task, post({ poseId })),
  match: () => apiRequest(root + 'match-loras', post()),
  image: (id: string, thumb = false) => apiUrl(root + 'images/' + id + '/file' + (thumb ? '?thumb=1' : '')),
  lab: (id: string) => apiRequest<ReferenceAsset>(root + 'images/' + id + '/lab', post()),
  save: (id: string, data: Partial<Translation>) => apiRequest(pose(id), { method: 'PUT', body: JSON.stringify(data) }),
  add: (id: string, loraId: string) => apiRequest(pose(id) + '/bindings', post({ loraId })),
  remove: (id: string, loraId: string) => apiRequest(pose(id) + '/bindings/' + encodeURIComponent(loraId), { method: 'DELETE' }),
};
