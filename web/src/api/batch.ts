import type { Batch, BatchInput, BatchItem } from '@shared/v2/batch-eval';
import type { DeleteOptions, PurgeResult } from '@shared/v2/lora-delete';
import { apiRequest } from './client';
import { apiUrl } from './transport';

const root = '/v2/batch-evals';
const post = (data = {}) => ({ method: 'POST', body: JSON.stringify(data) });
export const batches = {
  list: () => apiRequest<Batch[]>(root),
  get: (id: string) => apiRequest<Batch>(root + '/' + id),
  create: (input: BatchInput) => apiRequest<Batch>(root, post(input)),
  includeAll: (id: string, included: boolean) => apiRequest<Batch>(root + '/' + id + '/include-all', post({ included })),
  action: (id: string, action: 'prepare' | 'start' | 'pause' | 'cancel') => apiRequest<Batch>(root + '/' + id + '/' + action, post()),
  item: (i: BatchItem, action: 'skip' | 'retry') => apiRequest<Batch>(root + '/' + i.batchId + '/items/' + i.itemId + '/' + action, post()),
  edit: (i: BatchItem, patch: Partial<BatchItem>) => apiRequest<Batch>(root + '/' + i.batchId + '/items/' + i.itemId,
    { method: 'PUT', body: JSON.stringify(patch) }),
  frame: (runId: string, index: number) => apiUrl(root + '/frames/' + runId + '/' + index),
  video: (runId: string) => apiUrl('/v2/lora-test/runs/' + runId + '/video'),
  remove: (id: string) => apiRequest('/v2/loras/' + id + '/delete', post()),
  purge: (ids: string[], flags: DeleteOptions) =>
    apiRequest<PurgeResult>('/v2/loras/purge-rejected', post({ ...flags, ids, confirmed: true })),
};
