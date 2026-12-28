import { routerZh, routerEn } from './openrouter.ts';

const zh = {
  test: {
    check: '检查连接', checking: '正在检查连接…', ...routerZh,
    model: '选择分镜模型', unsupported: '指定模型不可用，提示词未发送。请重新选择分镜模型。', suggest: '生成分镜建议', suggesting: '正在生成建议…', apply: '采用建议', undo: '还原原文',
    suggestionCost: '仅点击时发送当前提示词，可能计费。不会发送图片。', invalid: '建议不完整或引用有变化，请重试。', pending: '正在处理上一次建议，请稍后再试。',
    shared: '男主和女主图片分别自动保存在本机，所有 LoRA 试片共用。替换或移除不影响历史试片。',
    loading: '正在读取共用图片…', saving: '正在保存图片…', loadError: '读取图片失败。', saveError: '未能保存，请检查图片格式、大小和磁盘空间。',
    reuse: '复用提示词', open: '快速测试', male: '男主', female: '女主', add: '插入引用', replace: '替换图片', upload: '上传图片',
    hint: '可选 PNG、JPEG 或 WebP，每张不超过 20 MB。按男主、女主排序，单图始终为 <Picture 1>。检查时会保存独立测试项目和图片，即使未生成也会保留。',
    settings: '快速 · 480p · 16:9 · 3 秒 · 静音 · 1 条', text: '未添加图片，将使用文生视频。',
    review: '检查提交内容', reviewing: '正在检查…', edit: '返回编辑', generate: '确认生成', cost: '提示词和所选图片将发送至下方 RunPod。生成可能产生费用。',
    submitting: '正在提交…', running: '正在生成视频…', complete: '测试完成', rate: '返回评分和备注',
    references: '请检查参考图的格式、大小、角色与引用顺序。',
    error: '请核对图片、角色引用、权重和 H3 配置后重试。', uncertain: '未能确认生成结果。请先检查当前任务，避免重复计费。', retry: '重新检查',
  },
};
const en: typeof zh = {
  test: {
    check: 'Check connection', checking: 'Checking connection…', ...routerEn,
    model: 'Choose shot model', unsupported: 'Requested model unavailable. Your prompt was not sent. Choose another shot model.', suggest: 'Suggest shot', suggesting: 'Generating suggestion…', apply: 'Use suggestion', undo: 'Restore original',
    suggestionCost: 'Only your prompt is sent on click. Charges may apply. Images stay local.', invalid: 'Incomplete suggestion or changed references. Try again.', pending: 'Another suggestion is pending. Try again shortly.',
    shared: 'Each lead is saved locally for all LoRA tests. Replacing or removing an image leaves previous tests unchanged.',
    loading: 'Loading shared images…', saving: 'Saving image…', loadError: 'Could not load images.', saveError: 'Could not save. Check the file format, size and disk space.',
    reuse: 'Reuse prompt', open: 'Quick test', male: 'Male lead', female: 'Female lead', add: 'Insert reference', replace: 'Replace image', upload: 'Upload image',
    hint: 'Optional PNG, JPEG or WebP, up to 20 MB each. Male lead first, then female lead. A single image is always <Picture 1>. Review saves a separate test project and images even if you never generate.',
    settings: 'Fast · 480p · 16:9 · 3 seconds · Silent · 1 clip', text: 'No images selected. This test uses text to video.',
    review: 'Review submission', reviewing: 'Checking…', edit: 'Back to edit', generate: 'Confirm and generate', cost: 'Your prompt and selected images will go to the RunPod below. Generation may incur charges.',
    submitting: 'Submitting…', running: 'Generating video…', complete: 'Test complete', rate: 'Return to rating and notes',
    references: 'Check reference image formats, sizes, roles and order.',
    error: 'Check the images, role references, weight and H3 settings, then retry.', uncertain: 'Result unknown. Check the current job before trying again to avoid duplicate charges.', retry: 'Check again',
  },
};
export const testCopy = { 'zh-CN': zh, 'en-US': en, 'ja-JP': en, 'ko-KR': en };
