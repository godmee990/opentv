import type { CanvasNode, ScriptShot } from '../../shared/types.ts';

export function preserveShotNodeBindings(
  prevShots: ScriptShot[] | undefined,
  nextShots: ScriptShot[],
  canvasNodes: CanvasNode[],
): ScriptShot[] {
  if (!prevShots?.length) return nextShots;
  const nodeIds = new Set(canvasNodes.map((n) => n.id));
  const sameCount = prevShots.length === nextShots.length;
  return nextShots.map((shot, idx) => {
    const matched =
      prevShots.find((p) => p.index === shot.index) ?? (sameCount ? prevShots[idx] : undefined);
    if (!matched) return shot;
    const next: ScriptShot = { ...shot };
    if (matched.imageNodeId && nodeIds.has(matched.imageNodeId)) {
      next.imageNodeId = matched.imageNodeId;
    }
    if (matched.videoNodeId && nodeIds.has(matched.videoNodeId)) {
      next.videoNodeId = matched.videoNodeId;
    }
    const nextHasDialogue = Boolean(shot.dialogue?.trim());
    const prevHadDialogue = Boolean(matched.dialogue?.trim());
    if (matched.audioNodeId && nodeIds.has(matched.audioNodeId) && (nextHasDialogue || !prevHadDialogue)) {
      next.audioNodeId = matched.audioNodeId;
    }
    return next;
  });
}
