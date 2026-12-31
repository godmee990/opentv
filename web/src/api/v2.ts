import { apiRequest as request } from './client';
import { apiUrl } from './transport';
import type { PromptInventory, PromptSlot, PromptPreview } from '@shared/v2/prompts';
import type { CallSummary, H3Health, LlmCallRecord, PublicSettings } from '@shared/v2/types';

const slotPath = (id: string) => '/v2/prompts/' + encodeURIComponent(id);
interface ScriptResult {
  status: string; upstreamError?: { message: string }; ref2vaPromptEn: string;
}
export const v2 = {
  lastFrameUrl: (projectId: string, relativePath: string, offset = 0.15) =>
    apiUrl('/v2/canvas-adult/last-frame?' + new URLSearchParams({ projectId, relativePath, offset: String(offset) })),
  expandScript: (input: { projectId: string; canvasId: string; scriptNodeId: string; shotId?: string; force?: boolean }, signal?: AbortSignal) =>
    request<import('@shared/types').CanvasDocument>('/v2/canvas-adult/expand-script',
      { method: 'POST', signal, body: JSON.stringify(input) }),
  canvasAssets: () => request<import('@shared/v2/lab').ReferenceAsset[]>('/v2/lora-test/assets'),
  expandVideo: (input: { projectId: string; canvasId: string; nodeId: string; prompt?: string;
    adultVideo: import('@shared/v2/canvas-adult').AdultVideoConfig }) =>
    request<ScriptResult & { ref2vaPromptZh: string; expandTraceId: string; translateTraceId: string | null }>(
      '/v2/canvas-adult/expand', { method: 'POST', body: JSON.stringify(input) }),
  translateVideo: (textZh: string, visualStyle: import('@shared/v2/visual-style').VisualStyle) => request<ScriptResult & { traceId: string }>(
    '/v2/canvas-adult/translate', { method: 'POST', body: JSON.stringify({ textZh, visualStyle }) }),
  prompts: () => request<PromptInventory>('/v2/prompts'),
  savePrompt: (id: string, customText: string, note: string) =>
    request<PromptSlot>(slotPath(id), { method: 'PUT', body: JSON.stringify({ customText, note }) }),
  resetPrompt: (id: string) => request<PromptSlot>(slotPath(id) + '/reset', { method: 'POST', body: '{}' }),
  previewPrompt: (id: string, variables: Record<string, string>) => request<PromptPreview>(
    slotPath(id) + '/preview', { method: 'POST', body: JSON.stringify({ variables }) }),
  testPrompt: (id: string, variables: Record<string, string>, userMessage: string) =>
    request<{ traceId: string; status: string; httpStatus: number | null; preview: string }>(
      slotPath(id) + '/test', { method: 'POST', body: JSON.stringify({ variables, userMessage }) }),
  creativeDefaults: () => request<import('@shared/v2/types').CreativeDefaults>('/v2/creative-defaults'),
  settings: () => request<PublicSettings>('/v2/settings'),
  save: (settings: PublicSettings, apiKey: string, baseline?: PublicSettings) => {
    // A background provision may have switched the pod since the settings page opened.
    const localH3 = Object.fromEntries(Object.entries(settings.localH3).filter(([name, value]) =>
      value !== baseline?.localH3[name as keyof PublicSettings['localH3']]));
    return request<PublicSettings>('/v2/settings', {
      method: 'PUT', body: JSON.stringify({ localH3, openrouter: { ...settings.openrouter, apiKey } }),
    });
  },
  saveCivitai: (apiKey: string, clearApiKey: boolean) => request<PublicSettings>('/v2/settings', {
    method: 'PUT', body: JSON.stringify({ civitai: { apiKey, clearApiKey } }),
  }),
  models: () => request<{ models: string[] }>('/v2/openrouter/models'),
  test: () => request<Pick<LlmCallRecord, 'traceId' | 'status' | 'httpStatus'>>('/v2/openrouter/test', { method: 'POST', body: '{}' }),
  health: () => request<H3Health>('/v2/h3/health', { method: 'POST', body: '{}' }),
  logs: (query: URLSearchParams) => request<{ items: CallSummary[]; hasMore: boolean }>('/v2/llm-logs?' + query),
  detail: (id: string) => request<LlmCallRecord>('/v2/llm-logs/' + encodeURIComponent(id)),
};
