export const directorProfiles = ['shot', 'general', 'sensitive'] as const;
export type DirectorProfile = typeof directorProfiles[number];
export type DirectorPrompts = Record<DirectorProfile, string>;
export type DirectorSettings = { revision: number; prompts: DirectorPrompts; defaults: DirectorPrompts };
export const directorLimit = 8000;
