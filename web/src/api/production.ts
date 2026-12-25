import type { PendingProduction, ProductionChoice, ProductionStatus } from '@shared/production';

export function productionApi(request: <T>(path: string, init?: RequestInit) => Promise<T>) {
  return {
    reconcileProduction(projectId: string, pending: PendingProduction) {
      return request<ProductionStatus>('/projects/' + encodeURIComponent(projectId) + '/agent/production/reconcile',
        { method: 'POST', body: JSON.stringify({ ...pending, verifiedFailed: true }) });
    },
    production(projectId?: string, catalog = false, choice?: ProductionChoice | null) {
      const path = projectId ? '/projects/' + encodeURIComponent(projectId) + '/agent/production' : '/agent/production';
      return request<ProductionStatus>(path + (catalog ? '?catalog=1' : ''),
        choice === undefined ? undefined : { method: 'POST', body: JSON.stringify(choice) });
    },
  };
}
