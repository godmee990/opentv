import type { LabCatalog, LabError, LabEvent, LabRequest } from '@shared/model-lab';
import { apiFetch } from './transport';
import { ApiError } from './job-poll';

export const modelLab = {
  async models(signal: AbortSignal): Promise<LabCatalog> {
    const response = await apiFetch('/model-lab/models', { signal, cache: 'no-store' });
    if (!response.ok) throw new ApiError('network', response.status);
    return response.json();
  },

  async chat(input: LabRequest, signal: AbortSignal, append: (text: string) => void): Promise<LabError | undefined> {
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
          if ('done' in event) return;
          if ('error' in event) return event.error;
          append(event.delta);
        }
      }
    } finally {
      reader.releaseLock();
    }
  },
};
