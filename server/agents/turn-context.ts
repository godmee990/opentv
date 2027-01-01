import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import { adultSummaries } from './adult-summary.ts';
import { assessPortraitInput } from '../../shared/portrait-policy.ts';
import type { AgentExplicitSettings, AgentMessage, CanvasDocument, ProjectMetadata } from '../../shared/types.ts';

export const TURN_GUIDANCE = () => resolvePromptSlot('opentv.agent.turn').effectivePrompt;

// Only element text is dynamic. Keep project content, mentions and chat text out of the instruction layer.
function element(name: string, text: string): string {
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<${name}>${escaped}</${name}>`;
}

function workspace(canvas: CanvasDocument, selected: Set<string>, dir?: string) {
  const summarize = adultSummaries(canvas, dir);
  const related = new Set(selected);
  const byId = new Map(canvas.nodes.map(n => [n.id, n]));
  const downstreamEditors = new Set<string>();
  for (const { source, target } of canvas.edges) {
    if (selected.has(target)) related.add(source);
    if (selected.has(source)) {
      related.add(target);
      if (byId.get(target)?.type === 'editor') downstreamEditors.add(target);
    }
  }
  // An edit to one shot should also account for the other inputs to its final cut.
  for (const { source, target } of canvas.edges) {
    if (downstreamEditors.has(target)) related.add(source);
  }

  const ids = [...related].filter(id => byId.has(id));
  const shown = new Set(ids.slice(0, 16));
  const edges = canvas.edges.filter(e => shown.has(e.source) && shown.has(e.target));
  return {
    nodes: [...shown].map(id => {
      const node = byId.get(id)!;
      const { type, data } = node;
      const portraitCheck = type === 'video' ? assessPortraitInput(canvas, node) : undefined;
      return {
        ...(portraitCheck ? { portraitCheck } : {}),
        id, type, label: data.label?.slice(0, 120), status: data.status, model: data.model,
        providerId: data.providerId, aspectRatio: data.aspectRatio, resolution: data.resolution,
        durationSec: data.durationSec, generateAudio: data.generateAudio, voiceId: data.voiceId,
        ...summarize(node),
        activeTakeIndex: data.activeTakeIndex, outputAssetIds: data.outputAssets?.slice(0, 4).map(a => a.id),
      };
    }),
    edges: edges.slice(0, 32).map(e => [e.source, e.target]),
    partial: ids.length > shown.size || edges.length > 32,
  };
}

export function buildTurnContext(input: {
  project: ProjectMetadata;
  canvas: CanvasDocument;
  contentRating?: 'normal' | 'adult';
  adultDir?: string;
  mode: string;
  selectedNodeIds?: string[];
  explicitSettings?: AgentExplicitSettings;
  decisions?: Array<{ key: string; value: string; messageId: string }>;
  previousMessages?: AgentMessage[];
  summary?: string;
  recentHistory?: string;
  choiceCardResponse?: AgentMessage['choiceCardResponse'];
  skills?: string;
  references: string[];
  query: string;
}): string {
  const { project, canvas, mode, references, query } = input;
  const selected = new Set(input.selectedNodeIds);
  const lock = canvas.consistencyLock;
  const characterIds = lock?.characterIds?.slice(0, 12) ?? [];
  const rows = [
    '<opentv_turn>',
    element('environment', JSON.stringify({
      projectId: project.id, canvasId: canvas.id, canvasName: canvas.name, revision: canvas.revision,
      ...(input.contentRating === 'adult' && { contentRating: 'adult' }),
      nodeCount: canvas.nodes.length, edgeCount: canvas.edges.length, mode,
    })),
    element('project_context', JSON.stringify({
      name: project.name, kind: project.kind, aspectRatio: project.aspectRatio,
      consistencyLock: lock && {
        locked: lock.locked, styleId: lock.styleId, paletteId: lock.paletteId, stylePrompt: lock.stylePrompt?.slice(0, 400),
        characters: characterIds.map(id => ({ id, name: project.entities?.find(e => e.id === id)?.name })),
      },
    })),
  ];

  if (input.summary) rows.push(element('history_summary', input.summary.slice(0, 2400)));
  if (input.recentHistory) rows.push(element('recent_history', input.recentHistory));
  if (input.decisions?.length) rows.push(element('confirmed_decision', JSON.stringify(input.decisions)));
  // A fresh CLI process has no chat history. Include recent user turns as historical evidence only.
  const previous = input.previousMessages?.slice(-3);
  if (previous?.length) {
    rows.push(element('previous_user_messages', JSON.stringify(previous.map(m => ({
      id: m.id, text: m.content.slice(0, 1000), truncated: m.content.length > 1000,
    })))));
  }
  if (selected.size) {
    rows.push(element('workspace_context', JSON.stringify(workspace(canvas, selected, input.adultDir))));
    rows.push(element('user_focus', JSON.stringify({ selectedNodeIds: [...selected] })));
    if (selected.size === 1 && canvas.nodes.some(n => n.type === 'stage3d' && selected.has(n.id))) {
      rows.push(element('stage_context', resolvePromptSlot('opentv.agent.stage').effectivePrompt));
    }
  }
  if (input.skills) rows.push(element('mounted_skills', input.skills));
  rows.push('<user_request>');
  if (input.explicitSettings && Object.keys(input.explicitSettings).length) {
    rows.push(element('explicit_settings', JSON.stringify(input.explicitSettings)));
  }
  if (input.choiceCardResponse) rows.push(element('choice_card_response', JSON.stringify(input.choiceCardResponse)));
  if (references.length) rows.push(element('references', references.join('\n')));
  rows.push(element('user_query', query), '</user_request>', '</opentv_turn>');
  return rows.join('\n');
}
