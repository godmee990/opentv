type Category = 'preset' | 'style' | 'motion' | 'acting' | 'pair' | 'blocking';
type Entry = { id: string; category: Category; label: string; tags: string; note: string };
type Copy = [label: string, tags: string, note: string];
const zh: Entry[] = [];
const en: Entry[] = [];

function entry(id: string, category: Category, chinese: Copy, english: Copy) {
  for (const [list, [label, tags, note]] of [[zh, chinese], [en, english]] as const) {
    list.push({ id, category, label, tags, note });
  }
}

entry('space', 'preset',
  ['空间叙事', '全景 · 调度', '先交代主体与环境的相对位置。让动作沿清晰的路径穿过画面，用前后景的遮挡变化揭示重点，落幅保留运动方向上的空间。'],
  ['Spatial storytelling', 'Wide · Blocking', 'Establish the subject in the space. Stage a clear path through the frame. Reveal the focal point as foreground overlaps shift. Leave room ahead of the movement.']);
entry('detail', 'preset',
  ['细节表演', '近景 · 情绪', '围绕原文最关键的一个动作构图。近景捕捉细微的重心或视线变化，让动作先于镜头，结束时短暂停稳，保留情绪余韵。'],
  ['Intimate performance', 'Close · Emotion', 'Frame the key action in close view. Catch a small shift of weight or gaze. Let the action lead the camera, then settle briefly on the emotional result.']);
entry('documentary', 'style',
  ['观察式纪录片', '自然光 · 跟拍', '从旁观者高度用现场光跟随主体，动作开始后镜头才轻微调整，保留自然停顿。'],
  ['Observational documentary', 'Available light · Follow', 'Observe at eye level in available light. Reframe slightly after the subject moves and keep natural pauses.']);
entry('realism', 'style',
  ['电影写实', '景深 · 侧光', '利用场景中已有光源塑造面部或主体轮廓，缓慢横移形成前景视差，让焦点随动作落定。'],
  ['Cinematic realism', 'Depth · Side light', 'Model the subject with a motivated light source. Slide slowly for foreground parallax and settle focus where the action lands.']);
entry('animation', 'style',
  ['角色动画', '预备 · 跟随', '用清晰剪影表现预备姿势，沿弧线完成主动作，末端稍晚停下，保持轮廓易读。'],
  ['Character animation', 'Anticipation · Follow-through', 'Stage a readable anticipation pose, move through a clear arc, then let the extremities settle a beat later. Keep the silhouette distinct.']);
entry('suspense', 'style',
  ['悬疑留白', '遮挡 · 构图', '在视线前方留出暗部，借已有前景局部遮挡，极慢推进到动作停顿处，不提前揭示画外信息。'],
  ['Suspense', 'Occlusion · Negative space', 'Hold a dark gap ahead of the gaze. Let existing foreground obscure part of the frame and creep forward until the action pauses. Keep offscreen information hidden.']);
entry('walk', 'motion',
  ['单人起步', '行走 · 重心', '起步时先把重心移到支撑脚，再迈出另一脚，脚跟落地后身体跟上。侧面中景保持脚步可见。'],
  ['First step', 'Solo · Walking', 'For a walk, shift weight onto the supporting foot, step out and let the torso follow heel contact. Use a side view that keeps the feet visible.']);
entry('run', 'motion',
  ['跑动急停', '单人 · 惯性', '跑停时缩短最后一步，屈膝吸收惯性，上身稍前倾再稳住。侧跟镜头随减速停下。'],
  ['Run to a stop', 'Solo · Momentum', 'When stopping a run, shorten the last stride and bend the knees. Let the torso pitch forward and recover as the tracking camera slows to a stop.']);
entry('enter', 'motion',
  ['入画停步', '进入 · 定机', '入画时先留出目的地，让主体从画边走入，停在三分线处再转向目标，机位保持不动。'],
  ['Enter and stop', 'Entrance · Locked camera', 'For an entrance, frame the destination first. Let the subject step in from the edge, stop on a third and turn toward the target. Hold the camera still.']);
entry('exit', 'motion',
  ['转身出画', '离开 · 方向', '离场时视线先移向出口，肩胯跟转，顺原运动方向出画，镜头在空出的区域稍停。'],
  ['Turn and leave', 'Exit · Direction', 'On exit, lead with the gaze, then turn shoulders and hips. Leave in the established direction. Hold briefly on the vacated space.']);
entry('reaction', 'acting',
  ['听见后的反应', '表情 · 视线', '表现反应时先让手上动作停住，眼睛移向刺激来源，头部稍后跟随。近景保留眼神落点。'],
  ['React to a cue', 'Expression · Gaze', 'For a reaction, pause the ongoing gesture, shift the eyes toward the cue and let the head follow. Keep the eyeline readable in close view.']);
entry('smile', 'acting',
  ['克制微笑', '单人 · 表情', '微笑时先放松下颌，眼角微收，嘴角最后轻抬；固定近景，避免夸张抬眉。'],
  ['Restrained smile', 'Solo · Expression', 'For a subtle smile, relax the jaw, soften the eyes and lift the corners of the mouth last. Hold close without an exaggerated brow lift.']);
entry('exchange', 'pair',
  ['双人递物', '交接 · 手部 · 连续性', '递物时两人分居左右，物件始终可见。接方握稳后递方再松手，保持同一只手、物件朝向和高度。'],
  ['Pass an object', 'Two people · Hands · Continuity', 'For a handoff, keep both people on opposite sides and the object visible. The receiver grips before the giver releases. Match the hand, orientation and height throughout.']);
entry('glance', 'pair',
  ['双人对视', '反应 · 轴线', '对视时保持两人左右位置，一人先抬眼，另一人停半拍后回应。机位留在视线轴同侧。'],
  ['Exchange a look', 'Two people · Reaction · Axis', 'For a shared look, hold left and right positions. One looks up and the other responds half a beat later. Stay on one side of the eyeline axis.']);
entry('cross', 'blocking',
  ['错身跟拍', '双人 · 遮挡 · 运镜', '两人错身时分置近远两条路径，镜头沿主角方向平移，短暂遮挡后仍跟住同一人，保持行进方向。'],
  ['Cross paths', 'Two people · Tracking · Occlusion', 'When two people pass, separate their paths in depth. Track the lead laterally and stay with the same subject after the brief overlap. Preserve screen direction.']);
entry('match', 'blocking',
  ['动作衔接', '连续性 · 机位', '延续已有动作时对齐起始姿态、持物手和运动方向。沿轴线同侧平移，动作落点留在画内。'],
  ['Match movement', 'Continuity · Camera position', 'When continuing an action, match the opening pose, occupied hand and screen direction. Slide on the same side of the axis and keep the endpoint in frame.']);

export const directorCatalog = { 'zh-CN': zh, 'en-US': en, 'ja-JP': en, 'ko-KR': en };
