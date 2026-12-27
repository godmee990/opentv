const zh = {
  intro: '在这里设置本机所有项目共用的创作指令。保存后从下一次请求生效。',
  titles: { shot: 'LoRA 分镜建议', general: 'AI 导演 · 正常', sensitive: 'AI 导演 · 敏感' },
  hints: {
    shot: '用于 LoRA 知识库 → 快速测试 → 生成分镜建议。只发送系统提示词和场景文字。试片规格仍为 3 秒、静音、16:9。',
    general: '用于画布 AI 导演的正常分支，包括自动判定为正常的请求。程序会追加分镜 JSON 结构和时长要求。',
    sensitive: '用于画布 AI 导演的敏感分支，包括自动判定为敏感的请求。程序会追加原文绑定、镜头顺序、素材编号和时长要求。',
  },
  notes: {
    shot: '建议保留 LoRA 触发词和 @[male]、@[female]、<Picture 1> 等引用标记。系统会核对返回的标记。',
    general: '只需描述叙事节奏、构图和调度。分镜脚本节点、模型选择和视频参数保持原设置。',
    sensitive: '可指定表演、景别和运镜。不会更改内容分级、模型审核或自动加载 LoRA。',
  },
  edit: '系统提示词', direction: '导演指令', saved: '已保存', changed: '未保存', builtin: '使用内置', custom: '已自定义',
  reset: '恢复内置', cancel: '撤销修改', save: '保存全部修改', saving: '保存中…', loading: '正在读取导演设置…',
  conflict: '另一窗口已保存新版本。请先复制要保留的内容，再重新加载。', reload: '重新加载',
  failed: '未能保存，修改仍在本页。请检查磁盘和目录权限。', load: '无法读取导演设置，请检查目录权限和配置文件。',
  empty: '提示词不能为空。请填写内容或恢复内置。', confirm: '重新加载会丢弃本页未保存的修改，继续吗？',
  toolbox: '镜头提示片段', append: '点击追加到当前指令，保存前可以继续修改。',
  examples: [
    ['构图', '明确前景、主体和背景的位置，让人物视线引导观众注意关键动作。'],
    ['运镜', '从稳定的中景开始，随主体动作缓慢推进，动作结束时停稳，避免突然变焦。'],
    ['表演', '用视线变化、手部动作和短暂停顿体现情绪，写清动作的起点和落点。'],
    ['光线', '说明主光方向、色温和阴影层次，保持人物面部受光与环境一致。'],
  ],
};
const en: typeof zh = {
  intro: 'These instructions apply to all local projects starting with the next request after you save.',
  titles: { shot: 'LoRA shot suggestion', general: 'Director · Normal', sensitive: 'Director · Sensitive' },
  hints: {
    shot: 'Used by Suggest shot in LoRA quick tests. Only the system prompt and scene text are sent. Test clips remain silent, 3 seconds and 16:9.',
    general: 'Applies to normal AI Director requests on the canvas, including automatic routing. OpenTV appends the JSON format and duration rules.',
    sensitive: 'Applies to sensitive AI Director requests on the canvas, including automatic routing. OpenTV appends source, sequence, reference and timing rules.',
  },
  notes: {
    shot: 'Keep LoRA triggers and reference markers such as @[male], @[female] and <Picture 1>. Returned markers are checked.',
    general: 'Describe pacing, composition and staging. Script nodes, model selection and video settings stay unchanged.',
    sensitive: 'Describe performance, framing and camera movement. Routing and provider policies still apply. LoRAs are not loaded automatically.',
  },
  edit: 'System prompt', direction: 'Directing instructions', saved: 'Saved', changed: 'Unsaved', builtin: 'Built-in', custom: 'Custom',
  reset: 'Restore default', cancel: 'Discard edits', save: 'Save all changes', saving: 'Saving…', loading: 'Loading director settings…',
  conflict: 'Another window saved changes. Copy your edits before reloading.', reload: 'Reload',
  failed: 'Save failed. Your edits are still here. Check disk space and permissions.', load: 'Unable to read settings. Check the file and folder permissions.',
  empty: 'Enter a prompt or restore the default.', confirm: 'Reload and discard all unsaved changes?',
  toolbox: 'Camera notes', append: 'Append a note to the current instructions, then edit it before saving.',
  examples: [
    ['Composition', 'Place foreground, subject and background precisely. Use eyelines to direct attention to the key action.'],
    ['Movement', 'Start in a steady medium shot, push in slowly with the action, and settle as it ends. Avoid abrupt zooms.'],
    ['Performance', 'Show emotion through eyelines, hand gestures and pauses. Give each action a clear start and finish.'],
    ['Lighting', 'Specify key light direction, color temperature and shadow detail. Match faces to the surrounding light.'],
  ],
};
export const directorCopy = { 'zh-CN': zh, 'en-US': en, 'ja-JP': en, 'ko-KR': en };
