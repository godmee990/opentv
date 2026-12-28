import { resolvePromptSlot } from '../v2/prompt-registry.ts';
import * as z from 'zod';
import { sceneSound } from '../../shared/scene-dialogue.ts';
import { readProduction } from '../../shared/adapt-production.ts';
import type { AdaptWorkflowResult } from '../../shared/remake-types.ts';
import type { CanvasDocument } from '../../shared/types.ts';
import { loadCreativeSopBundle } from './creative-sop.ts';
import type { Generate } from './episode-agent.ts';
import { RemakeError } from './url-ingest.ts';

const prose = z.string().trim().min(1).max(600).regex(/\p{Script=Han}/u);
const proposal = z.strictObject({
  decision: z.literal('propose'),
  originalAudioSafe: z.literal(true),
  summary: prose.max(200),
  cast: prose,
  environment: prose,
  action: prose,
  camera: prose,
});

function decline(): never {
  throw new RemakeError(422, 'SHOT_REVISION_DECLINED',
    '这一镜暂不拍。未能在保留原台词和剧情的前提下给出安全的调整方案，请先检查剧本或更换表演方式。');
}

// Text only. The caller can display the suggestion for approval. Do not use
// saved provider prompts, error bodies, frame assets or the original footage.
export async function proposeShot(
  workflow: AdaptWorkflowResult, canvas: CanvasDocument, index: number, note: string | undefined,
  generate: Generate, models: string[],
) {
  const { shots, characters, scenes } = workflow;
  const shot = shots[index - 1];
  if (!shot || shot.index !== index) throw new RemakeError(404, 'NOT_FOUND', '没有找到指定镜头。');
  const settings = readProduction(canvas.nodes);
  const videoId = 'adapt-shot-' + index + '-vid';
  const video = canvas.nodes.find(n => n.id === videoId && n.type === 'video');
  const script = canvas.nodes.find(n => n.id === 'adapt-script')?.data.scriptShots;
  const current = script?.find(s => s.index === index && s.videoNodeId === videoId);
  const inputs = canvas.edges.filter(e => e.target === videoId);
  const imageId = 'adapt-shot-' + index + '-img';
  const image = canvas.nodes.find(n => n.id === imageId && n.type === 'image');
  const originalRoute = settings.directVideo ? video?.data.mode === 'text-to-video' && !inputs.length :
    current?.imageNodeId === imageId && image?.data.status === 'completed' && !image.data.stale &&
    image.data.outputAssets?.[0]?.kind === 'image' && !image.data.outputAssets[0].sourceProjectId &&
    inputs.length === 1 && inputs[0].source === imageId &&
    (!inputs[0].targetHandle || ['in', 'first_frame'].includes(inputs[0].targetHandle)) &&
    (!video?.data.mode || ['image-to-video', 'first-frame'].includes(video.data.mode));
  if (!video || !originalRoute || !current || video.data.inputAssets?.length ||
      (current.dialogue ?? '').trim() !== shot.dialogue.trim()) {
    throw new RemakeError(409, 'SHOT_CHANGED', '当前镜头或首帧连线已变动，请刷新页面并核对剧本。');
  }
  const seconds = video.data.durationSec ?? current.durationSec;
  const cast = characters.filter(c => shot.characterIds.includes(c.id));
  const scene = scenes.find(s => s.id === shot.sceneId);
  const line = shot.dialogue.trim();
  const speaker = shot.speakerName?.trim() || characters.find(c => c.id === shot.characterIds[0])?.name.trim() || '旁白';
  const voice = characters.find(c => c.name.trim() === speaker)?.voiceStyle.trim() || '自然清晰';
  const adjacent = (i: number) => {
    const s = shots[i];
    if (!s) return;
    // Hand off the accepted staging, never the raw generation prompt or provider error.
    const neighbour = canvas.nodes.find(n => n.type === 'video' && n.id === 'adapt-shot-' + s.index + '-vid');
    const staged = neighbour?.data.status === 'completed' ? neighbour.data.adaptDirection : undefined;
    const memo = neighbour?.data.adaptContinuity;
    const actualEnding = memo?.status === 'observed' && !neighbour?.data.stale &&
      neighbour?.data.status === 'completed' && memo.assetId === neighbour.data.outputAssets?.[0]?.id
      ? memo.ending : undefined;
    return { actualEnding, title: staged?.summary ?? s.title, action: staged?.action ?? s.motionPrompt,
      sceneId: s.sceneId, dialogue: s.dialogue };
  };
  const context = JSON.stringify({
    note, seconds, aspectRatio: video.data.aspectRatio,
    cast: cast.map(({ name, description, visualPrompt }) => ({ name, description, visualPrompt })),
    environment: scene && { name: scene.name, description: scene.description, visualPrompt: scene.visualPrompt },
    previous: adjacent(index - 2),
    shot: { title: shot.title, sceneId: shot.sceneId, opening: current.visualPrompt, action: current.motionPrompt,
      camera: current.camera, dialogue: line, lines: current.lines, speaker: line ? speaker : undefined, voice: line ? voice : undefined },
    next: adjacent(index),
    audioSyncMode: settings.audioSyncMode,
  });
  const links = /(?:https?|file):\/\/|data:(?:video|image|audio)\//i;
  if (links.test(context)) decline();
  const system = resolvePromptSlot('opentv.revision', { directorSop: loadCreativeSopBundle().directorSop }).effectivePrompt;
  const { data } = await generate([{ role: 'system', content: system }, { role: 'user', content: context }], models, 2400);
  const parsed = proposal.safeParse(data);
  if (!parsed.success || links.test(JSON.stringify(parsed.data))) decline();
  const { summary, cast: subjects, environment, action, camera } = parsed.data;
  if (action === current.motionPrompt?.trim() || action === video.data.prompt?.trim()) decline();
  const audio = current.lines ? sceneSound(current.lines) : settings.audioSyncMode === 'tts'
    ? '本镜单独配音，画面不生成任何声音。'
    : !line ? '只保留环境声，人物不说话，无旁白。'
    : [`说话人：${speaker}。声线：${voice}。`,
      /旁白|画外音/.test(speaker) ? '画外普通话旁白，画中人物不开口。' : '只有说话人开口，普通话，口型同步。',
      `逐字说一次：“${line}”。不加其他对白。`].join('');
  const prompt = [`虚构成年角色，真人实拍，${seconds} 秒连续镜头。自然速度，不显示文字或字幕。`,
    ...(settings.directVideo ? [] : ['以已确认的首帧为准，保留面貌服装和人物站位，接着表演。']),
    subjects, environment, action, camera, audio].join('\n');
  return { proposal: { summary, action, prompt } };
}
