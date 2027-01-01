import { agentProviderModelId } from '../../shared/agent-model-id.ts';
import adultModels from '../../shared/v2/adult-agent-models.json' with { type: 'json' };
import type { AgentSession, UserSettingsConfig } from '../../shared/types.ts';
import { NATIVE_AGENT_ID, textProviderId } from './session-provider.ts';
import { promptDirectory, resolvePromptSlot } from '../v2/prompt-registry.ts';
import { settingsStore } from '../v2/settings.ts';

export function nativeContentModel(defaults?: UserSettingsConfig) {
  return (defaults?.defaultAgent?.agentId === NATIVE_AGENT_ID && defaults.defaultAgent.modelId) ||
    defaults?.defaultModels?.text || '';
}

export function turnRating(session: Pick<AgentSession, 'contentRating'>): 'adult' | 'normal' {
  return session.contentRating === 'adult' ? 'adult' : 'normal';
}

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

export function modelAfterRatingChange(session: AgentSession, rating: AgentSession['contentRating'], defaults: UserSettingsConfig) {
  const override = adultChatOverride({ ...session, contentRating: 'adult' }, undefined,
    defaults.defaultAgent?.modelId, defaults.defaultModels?.text);
  if (rating === 'adult') {
    if (!session.textTarget && !session.messages.length && session.state === 'idle') return override;
  } else if (session.contentRating === 'adult' && override === session.modelId) {
    const normal = nativeContentModel(defaults);
    if (!session.textTarget || textProviderId(normal) === session.textTarget.providerId) return normal;
  }
}

export function framedPrompt(prompt: string, adult: boolean) {
  return adult ? resolvePromptSlot('v2.ref2va.sensitive_framing').effectivePrompt + '\n\n' + prompt : prompt;
}
