export const stageIds = [
  'user_input', 'assistant', 'prompt_edit', 'story_director', 'reference', 'adaptation',
  'storyboard_script', 'entity_analysis', 'production', 'review', 'ref2va_expand', 'h3_render', 'action_knowledge', 'rated_director', 'lora_knowledge', 'batch_eval',
] as const;
export type StageId = typeof stageIds[number];

export interface WorkflowStageNode {
  id: StageId;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
  upstreamStageIds: StageId[];
  downstreamStageIds: StageId[];
}
export interface WorkflowStageEdge { from: StageId; to: StageId }

export interface PromptSlotDefinition {
  slotId: string;
  stageId: StageId;
  group: 'opentv_original' | 'v2_ref2va' | 'v2_sensitive';
  titleZh: string;
  titleEn: string;
  purposeZh: string;
  purposeEn: string;
  triggerEntryPoints: string[];
  inputs: Array<{ name: string; descriptionZh: string; descriptionEn: string; required: boolean }>;
  outputContractZh: string;
  outputContractEn: string;
  impactWarningZh: string;
  impactWarningEn: string;
  sourceRef: string;
  readonly baselineText: string;
  injectedRulesNoteZh: string;
  injectedRulesNoteEn: string;
}

export interface PromptSlot extends PromptSlotDefinition {
  activeText: string;
  isModified: boolean;
  note: string;
  updatedAt: string | null;
  recentCallCount: number;
}

export interface PromptInventory {
  stages: WorkflowStageNode[];
  edges: WorkflowStageEdge[];
  slots: PromptSlot[];
}

export interface PromptPreview {
  slotId: string;
  source: 'baseline' | 'custom';
  baselineText: string;
  activeText: string;
  injectedSuffix: string;
  effectivePrompt: string;
}
