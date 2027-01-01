import type { CanvasDocument, CanvasNode } from '../../shared/types.ts';
import { adultInputs, compileCanvasAdultManifest, upstreamVideoAsset } from '../../shared/v2/canvas-adult.ts';
import { isSixSectionPrompt } from '../../shared/v2/six-section.ts';
import { labStore } from '../v2/lab-store.ts';
import type { McpDeps } from '../mcp/tools.ts';

export function summarizeRead(canvas: CanvasDocument, deps: McpDeps, nodes = canvas.nodes) {
  if (deps.contentRating !== 'adult') return nodes;
  const summarize = adultSummaries(canvas, deps.executor.canvasH3.dir);
  return nodes.map(node => ({ ...node, adultSummary: summarize(node) }));
}

export function adultSummaries(canvas: CanvasDocument, dir?: string) {
  const byId = new Map(canvas.nodes.map(n => [n.id, n]));
  const names = dir && canvas.nodes.some(n => n.data.contentRating === 'adult')
    ? new Map(labStore(dir).loras.active().map(l => [l.id, l.displayName])) : undefined;
  return (node: CanvasNode) => {
    const { contentRating, adultDirector: director, adultVideo: video, scriptShots: shots = [] } = node.data;
    if (contentRating !== 'adult') return;
    if (node.type === 'director') return { contentRating, visualStyle: director?.visualStyle ?? node.data.visualStyle ??
      director?.storyBible.visualStyle ?? 'auto', qualityPreset: director?.qualityPreset,
      loraPool: director?.storyBible.loraPoolPolicy, shotCount: shots.length };
    if (node.type === 'script') return { contentRating, shotCount: shots.length, shots: shots.map(s => {
      const linked = s.videoNodeId ? byId.get(s.videoNodeId) : undefined;
      const options = linked?.data.adultVideo;
      const loraId = options ? options.loraId : s.loraId ?? null;
      return { index: s.index, shotId: s.id, videoNodeId: s.videoNodeId, title: s.title.slice(0, 100),
        loraId, loraName: names?.get(loraId ?? '') ?? options?.loraName ?? null,
        loraStrength: options?.loraStrength ?? s.loraStrength, durationSec: options?.durationSec ?? s.durationSec,
        continuityMode: options?.continuityMode ?? s.continuityMode ?? 'none',
        hasPrompts: isSixSectionPrompt(options?.ref2vaPromptZh ?? s.ref2vaPromptZh ?? '') &&
          isSixSectionPrompt(options?.ref2vaPromptEn ?? s.ref2vaPromptEn ?? ''), hasVideo: !!upstreamVideoAsset(linked) };
    }) };
    if (node.type !== 'video' || !video) return;
    const { images, video: prior } = adultInputs(canvas, node.id);
    let referenceCount;
    try {
      referenceCount = compileCanvasAdultManifest(images, prior, video.references, video.continuityMode).length;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      referenceCount = '>9';
    }
    return { contentRating, loraId: video.loraId, loraName: names?.get(video.loraId ?? '') ?? video.loraName ?? null,
      loraStrength: video.loraStrength, continuityMode: video.continuityMode, visualStyle: video.visualStyle ?? node.data.visualStyle ?? 'auto',
      durationSec: video.durationSec, hasRef2vaZh: isSixSectionPrompt(video.ref2vaPromptZh),
      hasRef2vaEn: isSixSectionPrompt(video.ref2vaPromptEn), referenceCount, hasVideo: !!upstreamVideoAsset(node) };
  };
}
