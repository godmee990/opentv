import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { CanvasNodeData } from '../shared/types.ts';

type StoryboardContext = {
  jobId: string;
  projectId: string;
  canvasId: string;
  nodeId: string;
  treatment: CanvasNodeData['scriptTreatment'];
  route: 'general' | 'sensitive' | 'pending';
};

type Cause = 'provider_filter' | 'provider_refusal' | 'structured_refusal' | 'prose_refusal'
  | 'length' | 'empty' | 'invalid_json' | 'local_validation' | 'local_plot' | 'local_dialogue'
  | 'missing_shots' | 'missing_scene' | 'missing_claim' | 'missing_event' | 'local_timing' | 'ambiguous'
  | 'timeout' | 'network' | 'http_error' | 'provider_error' | 'cancelled' | 'success';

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
  systemPromptHash: string | null;
  cause: Cause;
};

const raw = Symbol('writer response');
type ActiveDiagnostic = StoryboardDiagnostic & { [raw]?: string | null };
const scope = new AsyncLocalStorage<ActiveDiagnostic>();

export function captureMarker(directory: string, projectId: string, canvasId: string, nodeId: string) {
  const key = createHash('sha256').update(JSON.stringify([projectId, canvasId, nodeId])).digest('hex');
  return join(directory, 'capture-' + key + '.once');
}

async function claimCapture(directory: string, context: StoryboardContext) {
  const marker = captureMarker(directory, context.projectId, context.canvasId, context.nodeId);
  try {
    if (await realpath(directory) !== resolve(directory)) return false;
    const stat = await lstat(marker);
    if (!stat.isFile() || stat.size !== 0 || stat.nlink !== 1) return false;
    await unlink(marker);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not check storyboard capture.');
    return false;
  }
}

export function storyboardText(text: string) {
  const record = scope.getStore();
  if (record?.[raw] === null && !/(?:\bsk-[\w-]{12,}|bearer\s+\S+|authorization\s*:|x-opentv-token)/i.test(text)) {
    record[raw] = text;
  }
}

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
    record.systemPromptHash = input.systemPrompt ? createHash('sha256').update(input.systemPrompt).digest('hex') : null;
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
  return Object.assign(new Error(message), { storyboardCause: cause });
}

export function storyboardRoute(route: 'general' | 'sensitive') {
  const record = scope.getStore();
  if (record) record.route = route;
}

export async function diagnoseStoryboard<T>(
  directory: string | undefined, context: StoryboardContext, run: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal, timeoutMs = 120_000,
) {
  const record: ActiveDiagnostic = {
    [raw]: directory && await claimCapture(directory, context) ? null : undefined,
    ...context, timestamp: new Date().toISOString(), mode: context.treatment === 'auto' ? 'auto' : 'manual',
    requestedModel: null, requestedProvider: null, resolvedModel: null, resolvedProvider: null,
    returnedModel: null, returnedProvider: null, generationId: null, finish_reason: null,
    native_finish_reason: null, systemPromptHash: null, cause: 'provider_error',
  };
  const deadline = new AbortController();
  const signal = parent ? AbortSignal.any([parent, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new DOMException('Storyboard writing timed out. Check the provider and try again.', 'TimeoutError')), timeoutMs);
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(signal.reason);
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    const result = await Promise.race([stopped.promise, scope.run(record, run, signal)]);
    signal.throwIfAborted();
    record.cause = 'success';
    return result;
  } catch (error) {
    if (deadline.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) record.cause = 'timeout';
    else if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) record.cause = 'cancelled';
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    if (directory) await saveDiagnostic(directory, { ...record }).catch(() => console.warn('Could not save local storyboard diagnostics.'));
  }
}

async function saveDiagnostic(directory: string, record: ActiveDiagnostic) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(record.jobId)) throw Error('Invalid job ID');
  await mkdir(directory, { recursive: true });
  if (await realpath(directory) !== resolve(directory)) throw Error('Unexpected diagnostics directory');
  const base = join(directory, 'storyboard-' + record.jobId);
  const options = { flag: 'wx', mode: 0o600 };
  await writeFile(base + '.json', JSON.stringify(record, null, 2), options);
  if (typeof record[raw] === 'string') await writeFile(base + '.raw.txt', record[raw], options);
}
