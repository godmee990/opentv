import { agentProviderModelId } from '../../shared/agent-model-id.ts';
import adultModels from '../../shared/v2/adult-agent-models.json' with { type: 'json' };
import type { AgentSession } from '../../shared/types.ts';
import { promptDirectory, resolvePromptSlot } from '../v2/prompt-registry.ts';
import { settingsStore } from '../v2/settings.ts';

export function adultModel(dir = promptDirectory()) {
  if (!dir) return undefined;
  const router = settingsStore(dir).read().openrouter;
  return router.adultAgentModel || router.sensitiveModel || router.defaultModel;
}

export function isConfiguredRouterModel(id: string) {
  if (adultModels.some(model => model.id === id)) return true;
  const dir = promptDirectory();
  if (!dir) return false;
  const router = settingsStore(dir).read().openrouter;
  return [router.adultAgentModel, router.sensitiveModel, router.defaultModel].includes(id);
}

export function adultChatOverride(session: Pick<AgentSession, 'contentRating' | 'manualModel' | 'modelId'>,
  explicit?: string, defaultId?: string, defaultText?: string) {
  const automatic = (id?: string) => !id || id === 'default' || id === defaultId || id === defaultText;
  if (session.contentRating !== 'adult' || session.manualModel || !automatic(explicit)) return;
  if (!automatic(session.modelId) && !session.modelId.startsWith('byok:openrouter:')) return;
  const model = adultModel();
  return model ? agentProviderModelId('openrouter', model) : undefined;
}

export function framedPrompt(prompt: string, adult: boolean) {
  return adult ? resolvePromptSlot('v2.ref2va.sensitive_framing').effectivePrompt + '\n\n' + prompt : prompt;
}
