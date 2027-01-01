import adultAgentModels from './adult-agent-models.json' with { type: 'json' };

export function adultAgentOptions(language: 'en' | 'zh') {
  return adultAgentModels.map(model => ({
    id: model.id,
    label: `${model.id} · ${model[language]} · ${model.context} · ${model.price}`,
  }));
}
