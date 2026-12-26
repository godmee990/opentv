export const parameterLimits = {
  temperature: [0, 2],
  top_p: [0, 1],
  max_tokens: [1, 1048576],
} as const;

export type LabParameter = keyof typeof parameterLimits;
export type LabSettings = { system: string } & Partial<Record<LabParameter, number>>;
export type LabMessage = { role: 'user' | 'assistant'; content: string };
export const labEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'enabled', 'default'] as const;
export type LabEffort = typeof labEfforts[number];
export type LabTurn = {
  id: string; updated: number; status: 'stop' | 'done' | LabError;
  question: string; answer: string; model: string; effort?: LabEffort;
};
export type LabSession = { id: string; title: string; updated: number; count: number; unfinished: number };
export type LabRequest = LabSettings & { model: string; messages: LabMessage[]; sessionId?: string; turnId?: string; prior?: number; effort?: LabEffort };
export type LabModel = {
  efforts?: LabEffort[];
  id: string;
  name: string;
  parameters: string[];
  context?: number;
  free: boolean;
  prices?: [number, number];
};
export type LabCatalog = { configured: boolean; models: LabModel[] };
export type LabError = 'configure' | 'forbidden' | 'auth' | 'credits' | 'rate' | 'unsupported' | 'unavailable'
  | 'empty' | 'network' | 'invalid' | 'interrupted' | 'stopped' | 'timeout' | 'content_filter' | 'length' | 'error';
export type LabResult = ({ error: LabError } | { done: true; finish?: 'done' }) & { unsaved?: boolean; diagnostics?: import('./openrouter-text.ts').TextDiagnostics };
export type LabEvent = { delta: string } | LabResult;
