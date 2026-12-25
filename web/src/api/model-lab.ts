import type { LabCatalog, LabError, LabEvent, LabRequest, LabSession, LabTurn } from '@shared/model-lab';
import { apiFetch } from './transport';
import { ApiError } from './job-poll';

export const modelLab = {
  async search(query: string, signal: AbortSignal): Promise<LabSession[]> {
    const res = await apiFetch('/model-lab/sessions/search', { method: 'POST', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query) });
    if (!res.ok) throw new ApiError('history', res.status);
    return res.json();
  },
  async turns(id: string): Promise<LabTurn[]> {
    const res = await apiFetch('/model-lab/sessions/' + encodeURIComponent(id), { cache: 'no-store' });
    if (!res.ok) throw new ApiError('history', res.status);
    return res.json();
  },
  async remove(id: string) {
    const res = await apiFetch('/model-lab/sessions/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!res.ok) throw new ApiError('history', res.status);
  },
  async models(signal: AbortSignal): Promise<LabCatalog> {
    const response = await apiFetch('/model-lab/models', { signal, cache: 'no-store' });
    if (!response.ok) throw new ApiError('network', response.status);
    return response.json();
  },

  async chat(input: LabRequest, signal: AbortSignal, append: (text: string) => void): Promise<LabError | 'unsaved' | undefined> {
    const response = await apiFetch('/model-lab/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
    });
    if (!response.ok) return response.status === 409 ? 'configure'
      : [400, 413].includes(response.status) ? 'invalid' : 'network';
    if (!response.body) return 'empty';
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) return 'interrupted';
        const rows = (pending + part.value).split('\n');
        pending = rows.pop() ?? '';
        for (const row of rows) {
          const event: LabEvent = JSON.parse(row);
          if ('done' in event) return event.unsaved ? 'unsaved' : undefined;
          if ('error' in event) return event.error;
          append(event.delta);
        }
      }
    } finally {
      reader.releaseLock();
    }
  },
};
