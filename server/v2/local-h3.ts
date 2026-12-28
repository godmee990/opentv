import type { H3Health, V2Settings } from '../../shared/v2/types.ts';

type H3 = V2Settings['localH3'];

export function h3Payload(settings: H3, prompt: string) {
  return { ...settings.defaults, prompt, prompt_provider: 'none' as const };
}

export async function checkH3(config: H3, send: typeof fetch = fetch): Promise<H3Health> {
  async function probe(url: string) {
    try {
      const res = await send(url, { signal: AbortSignal.timeout(12_000), redirect: 'error' });
      if (!res.ok) return { detail: 'HTTP ' + res.status };
      return { detail: 'HTTP ' + res.status, data: await res.json() };
    } catch (error) {
      return { detail: error instanceof Error ? error.name : 'Network error' };
    }
  }
  const [bridge, info, models] = await Promise.all([
    probe(new URL('api/ref2va', config.bridgeUrl + '/').href), probe(config.comfyUrl + '/object_info'),
    probe(config.comfyUrl + '/models/loras'),
  ]);
  const validList = Array.isArray(models.data) && models.data.every((value: unknown) => typeof value === 'string');
  const loras: string[] = validList ? models.data : [];
  const checks = [
    { name: 'Ref2VA bridge', ok: bridge.data?.origin === new URL(config.comfyUrl).origin,
      detail: bridge.data?.origin && bridge.data.origin !== new URL(config.comfyUrl).origin
        ? 'ComfyUI origin mismatch' : bridge.detail },
    { name: 'ComfyUI', ok: !!info.data && typeof info.data === 'object' && !Array.isArray(info.data), detail: info.detail },
    { name: '184 · MiniMaxH3ReferencePack', ok: !!info.data?.MiniMaxH3ReferencePack, detail: '/object_info' },
    { name: '185 · MiniMaxH3ReferenceToVideo', ok: !!info.data?.MiniMaxH3ReferenceToVideo, detail: '/object_info' },
    { name: 'LoRA', ok: validList, detail: validList ? String(loras.length) : models.detail },
    { name: 'prompt_provider', ok: h3Payload(config, '').prompt_provider === 'none', detail: 'none' },
  ];
  return { ok: checks.every(check => check.ok), checks, loras };
}
