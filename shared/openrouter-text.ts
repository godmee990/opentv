export type TextFailure = 'moderation' | 'refusal' | 'permission' | 'guardrail' | 'keyLimit' | 'workspace'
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
