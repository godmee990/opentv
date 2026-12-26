declare const __OPENTV_MOUNTED__: boolean;
const mounted = typeof __OPENTV_MOUNTED__ !== 'undefined' && __OPENTV_MOUNTED__;
const zh = {
  title: 'LoRA 知识库', sync: '同步目录', subtitle: '仅同步公开说明，权重按需下载。', search: '搜索名称、标签、触发词',
  all: '全部', installed: '已安装', favorite: '收藏', tested: '已测试', category: '分类', variants: '版本与文件',
  fair: '普通', good: '良好', excellent: '优秀', clear: '清除评分', grade: '个人评分', notes: '备注',
  name: '中文名称', description: '中文说明', tags: '分类标签（用逗号分隔）', strength: '推荐强度', example: '提示词示例',
  save: '保存', saved: '已保存', triggers: '原始触发词', original: '作者原文', license: '许可', unknown: '未注明',
  gallery: '加载外部示例（可能含敏感内容）', reveal: '取消模糊', blur: '模糊', history: '我的测试', cover: '设为封面',
  busy: '处理中…', error: '操作失败。同步请检查网络后重试，校验请核对挂载卷、文件摘要并刷新 ComfyUI 模型。', unavailable: '来源已移除', incompatible: '未确认兼容 H3',
  empty: '没有匹配的 LoRA。可同步 Sentinel7/h3 或登记已有权重。', download: '下载到 RunPod 并校验', verify: '重新校验',
  add: '登记已有权重', confirm: '我已确认此文件适用于 MiniMax H3，且允许使用', size: '字节数', filename: '文件名',
  config: '请在桌面端配置 lora-runpod.json，再校验权重。', copy: '复制示例', copied: '已复制', source: '来源',
  choose: '添加已安装的 LoRA', insert: '加入触发词', enabled: '启用', up: '上移', down: '下移', remove: '移除',
  combo: '组合名称', saveCombo: '保存组合', reuse: '载入组合', preview: '提示词与强度预览', close: '关闭',
  seed: '固定种子', weight: '强度', compare: '对比 A/B', jobs: '最多生成 2 个视频，共 {seconds} 秒，使用相同提示词、参考和种子。RunPod 运行时间可能产生费用。',
  arms: 'A 仅用 Turbo，B 加入已选组合。选定前保留原片。', manual: '请先选择正常或敏感模式，避免自动分类请求。',
  play: '同步播放', pause: '暂停', select: '选用', locked: '固定', pending: '尚未完成，使用相同设置重试。', chosen: '已选用',
  stale: '请重新选择已校验的版本', readonly: '仅支持单个 Ref2VA 视频，请检查模型、模式与批次数。',
};
const en: typeof zh = {
  title: 'LoRA library', sync: 'Sync catalog', subtitle: 'Sync public metadata. Download weights on demand.', search: 'Name, tag or trigger',
  all: 'All', installed: 'Installed', favorite: 'Favorite', tested: 'Tested', category: 'Category', variants: 'Version and file',
  fair: 'Fair', good: 'Good', excellent: 'Excellent', clear: 'Clear rating', grade: 'Your rating', notes: 'Personal notes',
  name: 'Chinese name', description: 'Chinese description', tags: 'Tags, separated by commas', strength: 'Suggested strength', example: 'Example prompt',
  save: 'Save', saved: 'Saved', triggers: 'Original triggers', original: 'Original text', license: 'License', unknown: 'Unspecified',
  gallery: 'Load external examples (may contain sensitive media)', reveal: 'Reveal', blur: 'Blur', history: 'My tests', cover: 'Set cover',
  busy: 'Working…', error: 'Check the connection, file verification and RunPod configuration.', unavailable: 'Source removed', incompatible: 'H3 compatibility unknown',
  empty: 'No matches. Sync Sentinel7/h3 or register existing weights.', download: 'Install and verify on RunPod', verify: 'Verify again',
  add: 'Register existing weights', confirm: 'I verified MiniMax H3 compatibility and permission to use this file', size: 'Bytes', filename: 'Filename',
  config: 'Configure lora-runpod.json in the desktop app before verifying weights.', copy: 'Copy example', copied: 'Copied', source: 'Source',
  choose: 'Add an installed LoRA', insert: 'Include triggers', enabled: 'Enabled', up: 'Move up', down: 'Move down', remove: 'Remove',
  combo: 'Combination name', saveCombo: 'Save combination', reuse: 'Load combination', preview: 'Prompt and weights preview', close: 'Close',
  seed: 'Fixed seed', weight: 'Weight', compare: 'Compare A/B', jobs: 'Up to 2 videos, {seconds} seconds total, with identical prompt, references and seed. RunPod runtime may incur charges.',
  arms: 'A uses Turbo alone. B adds your stack. The current output stays until you choose.', manual: 'Choose normal or sensitive mode first to avoid automatic classification.',
  play: 'Play together', pause: 'Pause', select: 'Use take', locked: 'Locked', pending: 'Incomplete. Retry with the same settings.', chosen: 'Selected',
  stale: 'Reselect a verified version', readonly: 'Use one Ref2VA video. Check model, mode and batch count.',
};
export const loraZh = mounted ? {} as typeof zh : zh;
export const loraEn = mounted ? {} as typeof zh : en;
