import type { CallSummary, H3Health, LlmCallRecord, PublicSettings } from '@shared/v2/types';

export function v2Client(request: <T>(path: string, init?: RequestInit) => Promise<T>) {
  return {
    settings: () => request<PublicSettings>('/v2/settings'),
    save: (settings: PublicSettings, apiKey: string) => request<PublicSettings>('/v2/settings', {
      method: 'PUT', body: JSON.stringify({ ...settings, openrouter: { ...settings.openrouter, apiKey } }),
    }),
    models: () => request<{ models: string[] }>('/v2/openrouter/models'),
    test: () => request<{ traceId: string }>('/v2/openrouter/test', { method: 'POST', body: '{}' }),
    health: () => request<H3Health>('/v2/h3/health', { method: 'POST', body: '{}' }),
    logs: (query: URLSearchParams) => request<{ items: CallSummary[]; hasMore: boolean }>('/v2/llm-logs?' + query),
    detail: (id: string) => request<LlmCallRecord>('/v2/llm-logs/' + encodeURIComponent(id)),
  };
}
