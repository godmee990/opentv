import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { CanvasNodeData } from '../shared/types.ts';

type StoryboardContext = {
  jobId: string;
  projectId: string;
  canvasId: string;
  nodeId: string;
  treatment: CanvasNodeData['scriptTreatment'];
  route: 'general' | 'sensitive';
};

type Cause = 'provider_filter' | 'provider_refusal' | 'structured_refusal' | 'prose_refusal'
  | 'length' | 'empty' | 'invalid_json' | 'local_validation' | 'local_plot' | 'local_dialogue'
  | 'missing_shots' | 'missing_scene' | 'missing_claim' | 'missing_event' | 'local_timing' | 'ambiguous'
  | 'network' | 'http_error' | 'provider_error' | 'cancelled' | 'success';

export type StoryboardDiagnostic = StoryboardContext & {
  timestamp: string;
  mode: 'manual' | 'auto';
  requestedModel: string | null;
  requestedProvider: string | null;
  resolvedModel: string | null;
  resolvedProvider: string | null;
  returnedModel: string | null;
  returnedProvider: string | null;
  generationId: string | null;
  finish_reason: string | null;
  native_finish_reason: string | null;
  systemPrompt: string | null;
  cause: Cause;
};

const scope = new AsyncLocalStorage<StoryboardDiagnostic>();

export function storyboardDirectory(projectsRoot?: string) {
  if (projectsRoot && resolve(projectsRoot).toLowerCase() === resolve('E:/OpenTV-Projects').toLowerCase()) {
    return 'E:/OpenTV-Exports/storyboard-diagnostics';
  }
}

export function storyboardRequest<T extends { systemPrompt?: string; model?: string; providerId?: string }>(input: T) {
  const record = scope.getStore();
  if (record) {
    record.requestedModel = input.model ?? null;
    record.requestedProvider = input.providerId ?? null;
    record.systemPrompt = input.systemPrompt ?? null;
  }
  return input;
}

export function storyboardResolved(model: string, provider: string) {
  const record = scope.getStore();
  if (record) {
    record.resolvedModel = model;
    record.resolvedProvider = provider;
  }
}

export function storyboardCause(cause: Cause) {
  const record = scope.getStore();
  if (record) record.cause = cause;
}

export function storyboardResponse(json: {
  id?: unknown; provider?: unknown; model?: unknown;
  choices?: { finish_reason?: unknown; native_finish_reason?: unknown;
    message?: { refusal?: unknown; content?: unknown } }[];
} | null) {
  const record = scope.getStore();
  if (!record) return;
  const choice = json?.choices?.[0];
  const label = (value: unknown) => typeof value === 'string' && !/^(?:sk-|bearer )/i.test(value) && /^[\w./:@ +()-]{1,160}$/.test(value) ? value : null;
  record.returnedModel = label(json?.model);
  record.returnedProvider = label(json?.provider);
  record.generationId = label(json?.id);
  record.finish_reason = label(choice?.finish_reason);
  record.native_finish_reason = label(choice?.native_finish_reason);
  const message = choice?.message;
  const refused = message?.refusal || (Array.isArray(message?.content) && message.content.some(b => b?.type === 'refusal'));
  if (refused || [record.finish_reason, record.native_finish_reason].some(r => r?.toLowerCase() === 'refusal')) {
    record.cause = 'provider_refusal';
  }
}

export function storyboardFailure(cause: Cause, message: string) {
  const record = scope.getStore();
  if (record && record.cause !== 'provider_refusal' && record.cause !== 'structured_refusal') record.cause = cause;
  return new Error(message);
}

export async function diagnoseStoryboard<T>(directory: string | undefined, context: StoryboardContext, run: () => Promise<T>) {
  if (!directory) return run();
  const record: StoryboardDiagnostic = {
    ...context, timestamp: new Date().toISOString(), mode: context.treatment === 'auto' ? 'auto' : 'manual',
    requestedModel: null, requestedProvider: null, resolvedModel: null, resolvedProvider: null,
    returnedModel: null, returnedProvider: null, generationId: null, finish_reason: null,
    native_finish_reason: null, systemPrompt: null, cause: 'provider_error',
  };
  try {
    const result = await scope.run(record, run);
    record.cause = 'success';
    return result;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') record.cause = 'cancelled';
    throw error;
  } finally {
    await saveDiagnostic(directory, record).catch(() => console.warn('Could not save local storyboard diagnostics.'));
  }
}

async function saveDiagnostic(directory: string, record: StoryboardDiagnostic) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(record.jobId)) throw Error('Invalid job ID');
  await mkdir(directory, { recursive: true });
  if (await realpath(directory) !== resolve(directory)) throw Error('Unexpected diagnostics directory');
  await writeFile(join(directory, 'storyboard-' + record.jobId + '.json'), JSON.stringify(record, null, 2),
    { flag: 'wx', mode: 0o600 });
}
