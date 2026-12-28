export const directorProfiles = ['shot', 'general', 'sensitive'] as const;
export type DirectorProfile = typeof directorProfiles[number];
export type DirectorPrompts<K extends DirectorProfile = DirectorProfile> = Record<K, string>;
export type DirectorSettings<K extends DirectorProfile = DirectorProfile> = { revision: number; prompts: DirectorPrompts<K>; defaults: DirectorPrompts<K> };
export const directorLimit = 8000;
export const validDirection = (value: string) => !!value.trim() && value.length <= directorLimit && !value.includes('\0');
export const appendDirection = (draft: string, note: string) => [draft.trimEnd(), note].filter(Boolean).join('\n');

export type DirectorPreset = { id: string; profile: DirectorProfile; name: string; prompt: string };
export type PresetLibrary = { revision: number; items: DirectorPreset[] };
export type PresetChange = { revision: number; profile: DirectorProfile } & (
  | { action: 'create'; name: string; prompt: string }
  | { action: 'rename'; id: string; name: string }
  | { action: 'update'; id: string; prompt: string }
  | { action: 'delete'; id: string }
);
export const presetLimit = 50;
export const presetNameLimit = 60;
export const presetNameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
export const validPresetName = (name: string) =>
  name.length <= presetNameLimit && !/[\p{Cc}\p{Cf}]/u.test(name) && !!presetNameKey(name);

export interface BenchInput {
  writer: 'director' | 'script';
  treatment: 'normal' | 'sensitive';
  story: string;
  model: string;
}
export interface BenchResult {
  signature: string;
  systemPrompt: string;
  prompt: string;
  model: string;
  revision: number;
  templates: import('./h3-sections.ts').Templates;
  sections: import('./h3-sections.ts').SectionNotes;
  result?: { title?: string; shots: import('./types.ts').ScriptShot[]; totalDurationSec?: number };
}
