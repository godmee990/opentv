import { agentProviderModelId } from '../../shared/agent-model-id.ts';
import type { AgentSession } from '../../shared/types.ts';
import { promptDirectory, resolvePromptSlot } from '../v2/prompt-registry.ts';
import { settingsStore } from '../v2/settings.ts';

export function adultModel(dir = promptDirectory()) {
  if (!dir) return undefined;
  const router = settingsStore(dir).read().openrouter;
  return router.adultAgentModel || router.sensitiveModel || router.defaultModel;
}

export function adultChatOverride(session: Pick<AgentSession, 'contentRating' | 'manualModel' | 'modelId'>,
  explicit?: string, defaultId?: string) {
  if (session.contentRating !== 'adult' || session.manualModel || (explicit && explicit !== 'default' && explicit !== defaultId)) return;
  if (session.modelId && session.modelId !== 'default' && !session.modelId.startsWith('byok:openrouter:')) return;
  const model = adultModel();
  return model ? agentProviderModelId('openrouter', model) : undefined;
}

export function framedPrompt(prompt: string, adult: boolean) {
  return adult ? resolvePromptSlot('v2.ref2va.sensitive_framing').effectivePrompt + '\n\n' + prompt : prompt;
}
