import { isSixSectionPrompt } from './six-section.ts';
import type { CanvasDocument, ScriptShot } from '../types.ts';
import { adultInputs } from './canvas-adult.ts';

export interface BatchStep {
  phase: 'expanding' | 'rendering';
  index: number;
  done: number;
  reused: number;
}

export async function runAdultBatch(shots: ScriptShot[], renderAll: boolean, signal: AbortSignal, ops: {
  current: () => Promise<CanvasDocument>;
  scriptId: string;
  progress: (step: BatchStep) => void;
  expand: (shot: ScriptShot) => Promise<void>;
  render: (canvas: CanvasDocument, id: string) => Promise<string>;
  invalid: string;
}) {
  let reused = 0;
  let done = 0;
  let previousTake: string | undefined;
  const ordered = shots.slice().sort((a, b) => a.index - b.index);
  for (const phase of ['expanding', 'rendering'] as const) {
    if (phase === 'rendering' && !renderAll) break;
    for (const [i, shot] of ordered.entries()) {
      signal.throwIfAborted();
      const index = i + 1;
      ops.progress({ phase, index, done, reused });
      const canvas = await ops.current();
      signal.throwIfAborted();
      const script = canvas.nodes.find(n => n.id === ops.scriptId);
      const node = canvas.nodes.find(n => n.id === shot.videoNodeId);
      const config = node?.data.adultVideo;
      if (script?.data.contentRating !== 'adult' || !script.data.scriptShots?.some(s =>
        s.id === shot.id && s.index === shot.index && s.videoNodeId === node?.id) ||
        !node || node.type !== 'video' || node.data.contentRating !== 'adult' || !config ||
        !canvas.edges.some(e => e.source === script.id && e.target === node.id)) throw new Error(ops.invalid);
      if (config.continuityMode !== 'none') {
        const prior = adultInputs(canvas, node.id).video;
        const take = prior?.data.takeHistory?.[prior.data.activeTakeIndex ?? -1];
        const path = take?.outputAssets?.find(a => a.kind === 'video')?.relativePath;
        if (!prior || prior.id !== ordered[i - 1]?.videoNodeId ||
          (phase === 'rendering' && (!path || take?.id !== previousTake ||
            prior.data.outputAssets?.find(a => a.kind === 'video')?.relativePath !== path))) {
          throw new Error(ops.invalid);
        }
      }
      const ready = isSixSectionPrompt(config.ref2vaPromptZh) && isSixSectionPrompt(config.ref2vaPromptEn) && !config.ref2vaZhDirty;
      if (phase === 'expanding') {
        if (renderAll && ready) reused++;
        else await ops.expand(shot);
      } else {
        if (!ready) throw new Error(ops.invalid);
        previousTake = await ops.render(canvas, node.id);
      }
      signal.throwIfAborted();
      ops.progress({ phase, index, done: ++done, reused });
    }
  }
}
