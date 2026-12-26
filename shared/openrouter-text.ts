export type TextFailure = 'region' | 'moderation' | 'refusal' | 'permission' | 'guardrail' | 'keyLimit' | 'workspace'
  | 'guardrailBudget' | 'expired' | 'auth' | 'forbidden' | 'credits' | 'rate' | 'network' | 'timeout'
  | 'invalid' | 'server' | 'unsupported' | 'unavailable' | 'error' | 'length' | 'empty' | 'interrupted' | 'stopped';

export type TextDiagnostics = {
  endpoint: string;
  model: string;
  parameters: {
    stream: boolean;
    temperature?: number;
    max_tokens?: number;
    top_p?: number;
    reasoning?: { enabled: boolean } | { effort: string };
    provider: { allow_fallbacks: false; require_parameters?: true };
    response_format?: { type: 'json_object' };
  };
  http?: number;
  at?: string;
  phase?: 'http' | 'response' | 'stream';
  bodyKind?: 'json' | 'invalid' | 'empty' | 'html' | 'text' | 'oversize' | 'unreadable';
  ray?: string;
  hasMessage?: boolean;
  rawKind?: 'json' | 'text' | 'invalid' | 'oversize';
  providerStatus?: 'PERMISSION_DENIED' | 'UNAUTHENTICATED' | 'RESOURCE_EXHAUSTED' | 'INVALID_ARGUMENT';
  blockReason?: 'SAFETY' | 'BLOCKLIST' | 'PROHIBITED_CONTENT' | 'SPII';
  guardrailBlocked?: true;
  code?: number | string;
  providerCode?: number | string;
  errorType?: string;
  limitSource?: string;
  provider?: string;
  returnedModel?: string;
  requestId?: string;
  generationId?: string;
  cost?: number;
  reason?: TextFailure;
};
