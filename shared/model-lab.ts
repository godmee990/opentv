export const parameterLimits = {
  temperature: [0, 2],
  top_p: [0, 1],
  max_tokens: [1, 1048576],
} as const;

export type LabParameter = keyof typeof parameterLimits;
export type LabSettings = { system: string } & Partial<Record<LabParameter, number>>;
export type LabMessage = { role: 'user' | 'assistant'; content: string };
export type LabRequest = LabSettings & { model: string; messages: LabMessage[] };
export type LabModel = {
  id: string;
  name: string;
  parameters: string[];
  context?: number;
  free: boolean;
  prices?: [number, number];
};
export type LabCatalog = { configured: boolean; models: LabModel[] };
export type LabError = 'configure' | 'auth' | 'credits' | 'rate' | 'unsupported' | 'unavailable'
  | 'empty' | 'network' | 'invalid' | 'interrupted';
export type LabEvent = { delta: string } | { error: LabError } | { done: true };
