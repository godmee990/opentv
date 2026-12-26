import type { TextDiagnostics } from '../../shared/openrouter-text.ts';

type ErrorBody = { kind: NonNullable<TextDiagnostics['bodyKind']>; value?: unknown };

async function readBytes(response: Response, limit: number): Promise<Uint8Array | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const bytes = new Uint8Array(limit);
  let size = 0;
  try {
    while (size < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      const part = value.subarray(0, limit - size);
      bytes.set(part, size);
      size += part.length;
    }
    return bytes.subarray(0, size);
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function readErrorEnvelope(response: Response): Promise<ErrorBody> {
  const limit = 64 * 1024 + 1;
  const bytes = await readBytes(response, limit);
  if (!bytes) return { kind: 'unreadable' };
  if (bytes.length === limit) return { kind: 'oversize' };
  const text = new TextDecoder().decode(bytes).trim();
  if (!text) return { kind: 'empty' };
  if (text.startsWith('<')) return { kind: 'html' };
  try {
    return { kind: 'json', value: JSON.parse(text) };
  } catch {
    return { kind: text.startsWith('{') || text.startsWith('[') ? 'invalid' : 'text', value: text };
  }
}

export async function readErrorBody(response: Response, options?: { allowText: boolean }): Promise<unknown> {
  const bytes = await readBytes(response, 4096);
  if (!bytes) return;
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    return options?.allowText && !/^\s*</.test(text) ? text : undefined;
  }
}
