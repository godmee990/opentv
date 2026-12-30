import type { UserSettingsConfig } from './types.ts';

export type OutputLanguage = NonNullable<UserSettingsConfig['outputLanguage']>;

export function outputLocale(language?: OutputLanguage) {
  return language === 'en' ? 'en-US' : 'zh-CN';
}

export const outputLanguageNames = { 'zh-CN': 'Simplified Chinese', 'en-US': 'English' };
