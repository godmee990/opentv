export const actionsEn = {
  title: 'Action KB (Adult)', crawl: 'Sync intimate partner poses', enrich: 'Recognize poses and translate terms',
  resume: 'Resume unfinished poses', stop: 'Stop', match: 'Auto-match LoRAs', rerun: 'Recognize again',
  bound: 'Bound', unbound: 'Unbound', pending: 'Awaiting recognition', all: 'All', bindings: 'LoRA bindings',
  poses: 'Poses', images: 'Images', search: 'Search poses, terms or LoRAs', terms: 'English terms (comma separated)',
  englishTitle: 'English title', stagingGuidanceEn: 'Staging in English', stagingGuidanceZh: 'Staging in Chinese',
  lab: 'Open in LoRA Lab', add: 'Bind LoRA', remove: 'Unbind', empty: 'No matching poses',
  manual: 'Manual', auto: 'Automatic', notice: 'Recognition sends up to two thumbnails per pose to OpenRouter.',
  saved: 'Saved', override: 'Manually edited. Recognizing this pose again will replace your edits.',
};
export const actionsZh: typeof actionsEn = {
  title: '动作知识库（成人分级）', crawl: '采集 / 同步双人亲密动作图', enrich: '视觉识别与英文专业词翻译',
  resume: '继续识别未完成项', stop: '停止', match: '自动匹配绑定 LoRA', rerun: '重新识别此动作',
  bound: '已绑定 LoRA', unbound: '未绑定 LoRA', pending: '待视觉识别', all: '全部', bindings: 'LoRA 绑定',
  poses: '动作', images: '图片', search: '搜索动作、专业词或 LoRA', terms: '英文专业词（逗号分隔）',
  englishTitle: '英文名称', stagingGuidanceEn: '英文调度说明', stagingGuidanceZh: '中文调度说明',
  lab: '带入 LoRA 试片台', add: '添加绑定 LoRA', remove: '解绑', empty: '没有匹配的动作',
  manual: '手动', auto: '自动', notice: '视觉识别将每组最多两张缩略图发送至 OpenRouter。',
  saved: '已保存', override: '已手动编辑。重新识别此动作将覆盖编辑内容。',
};
