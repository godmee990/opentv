import type { ProviderConfig } from '../../shared/types.ts';

function maskApiKey(key?: string): string | undefined {
  const trimmed = key?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}

export function sanitizeProviderForClient(provider: ProviderConfig): ProviderConfig {
  const { apiKey, ...rest } = provider;
  const hasApiKey = Boolean(apiKey?.trim());
  const apiKeyPreview = maskApiKey(apiKey);
  return {
    ...rest,
    hasApiKey,
    ...(apiKeyPreview ? { apiKeyPreview } : {}),
  };
}
