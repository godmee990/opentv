import type { CanvasDocument, CanvasNode, ProjectMetadata } from '../types.ts';

export const visualStyles = ['auto', 'anime_2d', 'live_action', '3d_cg', 'claymation', 'watercolor', 'vintage_film'] as const;
export type VisualStyle = typeof visualStyles[number];

export const ANIME_2D_LORA_STRENGTH = 0.35;

export function resolveRecommendedLoraStrength(style: VisualStyle | undefined, fallback = 0.8) {
  return style === 'anime_2d' ? ANIME_2D_LORA_STRENGTH : fallback;
}

export function strengthAfterStyleChange(before: VisualStyle | undefined, after: VisualStyle, current: number, fallback = 0.8) {
  if (before === after) return current;
  if (before === 'anime_2d' && current === ANIME_2D_LORA_STRENGTH) return fallback;
  return resolveRecommendedLoraStrength(after, current);
}

const cues = [
  ['anime_2d', /动漫|二次元|国漫|日漫|新海诚|\b(?:anime|2d[- ]animated|cel[- ]shaded|shinkai|manga)\b/gi],
  ['3d_cg', /\b3d[ -]?cg\b|3D动画|三维动画/gi],
  ['claymation', /claymation|黏土动画|粘土动画/gi],
  ['watercolor', /watercolou?r|水彩/gi],
  ['vintage_film', /vintage film|复古胶片/gi],
] as const;

export function inferProjectVisualStyle({ project, canvas, node, visualStyle, premise }: {
  project?: Pick<ProjectMetadata, 'entities' | 'visualStyle'> | null;
  canvas?: CanvasDocument | null;
  node?: CanvasNode;
  visualStyle?: VisualStyle;
  premise?: string;
}): VisualStyle {
  const nodes = canvas?.nodes ?? [];
  const script = node?.type === 'video' ? nodes.find(n => n.type === 'script'
    && canvas?.edges.some(edge => edge.source === n.id && edge.target === node.id)) : undefined;
  const owner = node?.data.adultDirectorId ?? script?.data.adultDirectorId;
  const director = nodes.find(n => n.id === owner);
  const related = [node, script, director];
  const explicit = [visualStyle, ...related.flatMap(n => [n?.data.adultVideo?.visualStyle, n?.data.visualStyle,
    n?.data.adultDirector?.visualStyle, n?.data.adultDirector?.storyBible.visualStyle]), project?.visualStyle]
    .find(s => s && s !== 'auto' && visualStyles.includes(s));
  if (explicit) return explicit;
  const text = [premise, canvas?.consistencyLock?.stylePrompt, canvas?.consistencyLock?.styleId,
    ...(project?.entities ?? []).flatMap(e => [e.description, e.visualPrompt]),
    ...nodes.flatMap(n => n.type === 'director' || n.type === 'script'
      ? [n.data.prompt, ...Object.values(n.data.adultDirector?.storyBible ?? {})]
      : n.type === 'image' || n.type === 'video' ? [n.data.prompt, n.data.presets?.styleId, ...(n.data.presets?.styleIds ?? [])] : []),
  ].join('\n');
  let result: VisualStyle = 'auto';
  let best = 0;
  for (const [style, pattern] of cues) {
    const count = text.match(pattern)?.length ?? 0;
    if (count > best) {
      best = count;
      result = style;
    }
  }
  return result;
}
