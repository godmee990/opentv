import * as z from 'zod';
import type { OpenRouterStatus, ProviderTestResult } from '../../shared/types.ts';
import { readBoundedResponse } from '../projects/prism-templates.ts';
import { compatibleFetch, compatHeaders } from './compatible.ts';

export const openRouterUrl = 'https://openrouter.ai/api/v1';

export function openRouterFailure(status: number) {
  switch (status) {
    case 401: return 'unauthorized';
    case 402: return 'credits';
    case 403: return 'forbidden';
    case 429: return 'rate';
    case 408:
    case 504: return 'timeout';
    default: return 'network';
  }
}

export function unauthorized(message: unknown): OpenRouterStatus {
  switch (message) {
    case 'No auth credentials found':
    case 'No API key in the Authorization header': return 'missingCredential';
    case 'Invalid API key: this is not an OpenRouter API key': return 'wrongProvider';
    case 'Missing Authentication header':
    case 'Malformed authentication credential': return 'malformed';
    case 'API key expired': return 'expired';
    case 'Invalid API key':
    case 'User not found.': return 'rejected';
    default: return 'unauthorized';
  }
}

export async function checkOpenRouter(key: string, parent?: AbortSignal): Promise<OpenRouterStatus> {
  if (/^Bearer(?:\s|$)/i.test(key)) return 'bearerPrefix';
  if (/^["']|["']$/.test(key)) return 'quoted';
  if (/^(?:undefined|null|<OPENROUTER_API_KEY>|YOUR_OPENROUTER_API_KEY|[*•]+)$/i.test(key)) return 'placeholder';
  const timeout = AbortSignal.timeout(8000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  try {
    const response = await compatibleFetch(openRouterUrl + '/key', {
      method: 'GET', redirect: 'error', signal, headers: compatHeaders(key),
    });
    if (response.status === 401) {
      try {
        const bytes = await readBoundedResponse(new Response(response.body, { headers: response.headers }), 16 * 1024);
        return unauthorized(JSON.parse(bytes.toString())?.error?.message);
      } catch {
        return 'unauthorized';
      }
    }
    if (!response.ok) {
      await response.body?.cancel();
      return openRouterFailure(response.status);
    }
    const bytes = await readBoundedResponse(response, 16 * 1024);
    z.object({ data: z.object({}), error: z.nullish(z.never()) }).parse(JSON.parse(bytes.toString()));
    return 'connected';
  } catch {
    return signal.aborted ? 'timeout' : 'network';
  }
}

export async function testOpenRouter(baseUrl: string, key?: string): Promise<ProviderTestResult> {
  if (baseUrl !== openRouterUrl) return { ok: false, message: 'Use the official OpenRouter Base URL.' };
  if (!key) return { ok: false, message: 'OpenRouter API key is required.' };
  const started = Date.now();
  const openRouterStatus = await checkOpenRouter(key);
  const ok = openRouterStatus === 'connected';
  return {
    ok, openRouterStatus, latencyMs: Date.now() - started,
    message: ok ? 'OpenRouter authenticated.' : 'OpenRouter authentication check failed.',
  };
}
