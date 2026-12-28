import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import cards from './choice-hint.json' with { type: 'json' };
import type { TurnLocale } from './turn-language.ts';

export function choiceHintFor(locale: TurnLocale) {
  const card = cards[locale];
  return resolvePromptSlot('opentv.agent.choices', { intro: cards.intro, ...card }).effectivePrompt;
}
