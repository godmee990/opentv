import type { QualityPreset } from './quality.ts';
export interface SshBinding {
  sshHost: string; sshPort: number; sshUser: string; sshKeyPath: string; remoteLorasDir: string;
  podId: string; networkVolumeId: string;
}

export interface V2Settings {
  runpodAuto: import('./runpod.ts').StoredCompute;
  civitai: { apiKey: string };
  openrouter: {
    apiKey: string;
    baseUrl: string;
    defaultModel: string;
    sensitiveModel: string;
    adultAgentModel?: string;
    timeoutMs: number;
    maxRetries: number;
  };
  localH3: Partial<SshBinding> & {
    machineId?: string;
    bridgeUrl: string;
    comfyUrl: string;
    podId: string;
    networkVolumeId: string;
    promptProvider: 'none';
    defaults: {
      qualityPreset: QualityPreset;
      width: number;
      height: number;
      durationSec: number;
      steps: number;
      seed: number;
      loraStrength: number;
    };
  };
}

export type CreativeDefaults = {
  openrouter: Pick<V2Settings['openrouter'], 'defaultModel' | 'sensitiveModel'>;
  localH3: Pick<V2Settings['localH3'], 'defaults'>;
};

export type PublicSettings = {
  runpodAuto: import('./runpod.ts').PublicCompute;
  civitai: { hasApiKey: boolean; last4: string };
  openrouter: Omit<V2Settings['openrouter'], 'apiKey'> & { hasApiKey: boolean; last4: string };
  localH3: V2Settings['localH3'];
};

export interface LlmCall {
  activeSlotIds?: string[];
  entryPoint: string;
  promptSlotId: string | null;
  model: string;
  params: {
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    responseFormat?: Record<string, unknown>;
    extra?: Record<string, unknown>;
  };
  messages: Array<{
    role: 'system' | 'user' | 'assistant';
    text: string;
    attachments?: Array<{
      kind: string;
      name: string;
      refTag?: string;
      mimeType?: string;
      byteSize?: number;
    }>;
  }>;
}

export interface LlmCallRecord extends LlmCall {
  traceId: string;
  timestamp: string;
  provider: 'openrouter';
  rawResponse: {
    text: string;
    usage?: Record<string, unknown>;
    finishReason?: string;
    modelReturned?: string;
  } | null;
  httpStatus: number | null;
  upstreamError: { code?: string; message: string; rawBodyExcerpt?: string } | null;
  latencyMs: number;
  status: 'ok' | 'error' | 'refused';
}

export type CallSummary = Pick<LlmCallRecord, 'traceId' | 'timestamp' | 'entryPoint' | 'promptSlotId' |
  'model' | 'status' | 'httpStatus' | 'latencyMs'>;

export interface H3Health {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
  loras: string[];
}
