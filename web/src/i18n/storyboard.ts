import type { Locale } from './locale.ts';

const messages: Record<string, Record<Locale, string>> = {
  'The writer could not confirm the original plot and dialogue. The previous story was kept.': {
    'zh-CN': '编剧未能确认原剧情和台词已保留。原有内容未被替换。',
    'en-US': 'The writer could not confirm the original plot and dialogue. The previous story was kept.',
    'ja-JP': '元の筋書きと台詞の保持を確認できませんでした。元の内容を保持しました。',
    'ko-KR': '원래 줄거리와 대사를 확인할 수 없어 기존 내용을 유지했습니다.',
  },
  'Storyboard request declined by the model.': {
    'zh-CN': '模型拒绝了这次分镜请求。请调整故事描述，避免露骨或过于血腥的细节。',
    'en-US': 'The model declined this storyboard request. Revise the brief to avoid explicit or graphic details.',
    'ja-JP': 'モデルが絵コンテのリクエストを拒否しました。露骨な描写を避けて内容を見直してください。',
    'ko-KR': '모델이 스토리보드 요청을 거절했습니다. 노골적이거나 잔혹한 묘사를 피하도록 내용을 수정하세요.',
  },
  'Storyboard output reached the token limit.': {
    'zh-CN': '分镜输出达到长度上限，未能完成。请减少镜头数或分段生成。',
    'en-US': 'The storyboard reached the output limit. Request fewer shots or split the story into sections.',
    'ja-JP': '絵コンテが出力上限に達しました。カット数を減らすか、分割して生成してください。',
    'ko-KR': '스토리보드 출력 한도에 도달했습니다. 장면 수를 줄이거나 나누어 생성하세요.',
  },
  'Storyboard response was empty.': {
    'zh-CN': '模型未返回分镜内容，请稍后重试。',
    'en-US': 'The model returned no storyboard content. Try again later.',
    'ja-JP': 'モデルから絵コンテの内容が返されませんでした。後でもう一度お試しください。',
    'ko-KR': '모델이 스토리보드 내용을 반환하지 않았습니다. 나중에 다시 시도하세요.',
  },
  'Storyboard response was not valid JSON.': {
    'zh-CN': '模型返回的分镜不是有效的 JSON，请重新生成。',
    'en-US': 'The model returned invalid storyboard JSON. Generate the storyboard again.',
    'ja-JP': '絵コンテの JSON が無効です。もう一度生成してください。',
    'ko-KR': '스토리보드 JSON 형식이 올바르지 않습니다. 다시 생성하세요.',
  },
  'Storyboard response did not contain usable shots.': {
    'zh-CN': '分镜缺少镜头或画面描述，请补充故事内容后重新生成。',
    'en-US': 'The storyboard is missing shots or scene descriptions. Add detail to the brief and try again.',
    'ja-JP': 'カットまたは場面の説明が不足しています。内容を補足して再生成してください。',
    'ko-KR': '장면 또는 장면 설명이 누락되었습니다. 내용을 보완하고 다시 생성하세요.',
  },
};

export function storyboardMessage(raw: string, locale: Locale) {
  return Object.hasOwn(messages, raw) ? messages[raw][locale] : undefined;
}
