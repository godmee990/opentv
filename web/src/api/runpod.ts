import type { GpuOffer, TeamStatus, Catalog, ComputePatch, ComputeStatus, Preview, PublicCompute } from '@shared/v2/runpod';
import { apiRequest } from './client';

function call<T>(path: string, data?: object, method = 'POST') {
  return apiRequest<T>('/v2/runpod/' + path, { method, body: JSON.stringify(data) });
}
export const computeApi = {
  team: () => call<TeamStatus>('status', undefined, 'GET'),
  offers: () => call<GpuOffer>('offers', undefined, 'GET'),
  start: ({ gpuTypeId, hourlyUsd }: GpuOffer) => call('provision', { confirmed: true, gpuTypeId, hourlyUsd }),
  touch: () => call('touch', {}),
  terminate: (podId: string, confirmInterrupt: boolean) => call('terminate', { confirmed: true, podId, confirmInterrupt }),
  status: () => call<ComputeStatus>('status', undefined, 'GET'),
  save: (data: ComputePatch) => call<PublicCompute>('settings', data, 'PUT'),
  catalog: () => call<Catalog>('catalog', {}),
  preview: (gpuTypeId?: string) => call<Preview>('provision', { dryRun: true, gpuTypeId }),
  launch: (preview: Preview) => call('provision', { confirmed: true, gpuTypeId: preview.gpuTypeId, preview }),
  cancel: (terminatePod: boolean) => call('provision/cancel', { terminatePod }),
  reconnect: () => call('reconnect', {}),
  reset: () => call('idle/reset', {}),
  pod: (id: string, action: 'adopt' | 'terminate' | 'stop') => {
    const path = 'pods/' + encodeURIComponent(id);
    return action === 'terminate' ? call(path, {}, 'DELETE') : call(path + '/' + action, {});
  },
};
