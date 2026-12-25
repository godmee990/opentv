import type { Locale } from './locale.ts';

const messages: Record<string, Record<Locale, string>> = {
  'Storyboard writing timed out. Check the provider and try again.': {
    'zh-CN': '分镜写作超时，原有分镜已保留。请检查模型服务后重试。',
    'en-US': 'Storyboard writing timed out. Check the provider and try again.',
    'ja-JP': '絵コンテ作成がタイムアウトしました。接続を確認してください。',
    'ko-KR': '스토리보드 작성 시간이 초과되었습니다. 연결을 확인하세요.',
  },
  'Storyboard writing was interrupted. Check saved shots before retrying.': {
    'zh-CN': '分镜写作已中断。请检查已保存的分镜后再重试。',
    'en-US': 'Storyboard writing was interrupted. Check saved shots before retrying.',
    'ja-JP': '絵コンテ作成が中断しました。保存済みの内容を確認してください。',
    'ko-KR': '스토리보드 작성이 중단되었습니다. 저장된 장면을 확인하세요.',
  },
  'Check the numbered scene headings and durations.': {
    'zh-CN': '请从场景 1 开始连续编号，每段写明 1 至 15 秒的整数时长和正文，并核对总时长。',
    'en-US': 'Number scenes from 1 and check each passage, duration (1–15 seconds) and total.',
    'ja-JP': 'シーン番号、本文、秒数と合計を確認してください。',
    'ko-KR': '장면 번호, 본문, 시간 및 총 길이를 확인하세요.',
  },
  'Check sourceIndices in shot #.': {
    'zh-CN': '第 # 镜的原文段落编号缺失、重复或顺序有误。请检查 sourceIndices，或给每段添加编号和时长后导入。',
    'en-US': 'Check sourceIndices in shot #. Use each paragraph once in order, or add timed scene headings to import.',
    'ja-JP': 'カット # の段落番号と順序を確認してください。',
    'ko-KR': '#번 장면의 문단 번호와 순서를 확인하세요.',
  },
  'Check sourceIndex and original text in shot #.': {
    'zh-CN': '第 # 镜的原文编号或内容不符，请检查 sourceIndex 或将原文导入为新脚本。',
    'en-US': 'Check sourceIndex and original text in shot # or import the source as a new script.',
    'ja-JP': 'カット # の sourceIndex と原文を確認してください。',
    'ko-KR': '#번 장면의 sourceIndex와 원문을 확인하세요.',
  },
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
  'Conflicting storyboard fields.': {
    'zh-CN': '模型返回了相互冲突的分镜字段，请检查原始回复。',
    'en-US': 'Conflicting storyboard fields.',
    'ja-JP': '絵コンテの項目が矛盾しています。回答を確認してください。',
    'ko-KR': '스토리보드 필드가 충돌합니다. 응답을 확인하세요.',
  },
  'Storyboard is missing shots.': {
    'zh-CN': '模型未返回有效的 shots 镜头列表，请检查分镜格式。',
    'en-US': 'Storyboard is missing shots.',
    'ja-JP': 'shots がありません。形式を確認してください。',
    'ko-KR': 'shots 목록이 없습니다. 형식을 확인하세요.',
  },
  'Missing plotPreserved confirmation.': {
    'zh-CN': '模型未明确确认保留剧情，请检查 plotPreserved 是否为 true。',
    'en-US': 'Missing plotPreserved confirmation.',
    'ja-JP': 'plotPreserved が true か確認してください。',
    'ko-KR': 'plotPreserved 값이 true인지 확인하세요.',
  },
  'The writer changed the original plot.': {
    'zh-CN': '模型报告剧情未保留，请核对故事要求。',
    'en-US': 'The writer changed the original plot.',
    'ja-JP': '元の筋書きが変わりました。内容を確認してください。',
    'ko-KR': '원래 줄거리가 바뀌었습니다. 내용을 확인하세요.',
  },
  'The writer changed the original dialogue.': {
    'zh-CN': '原始台词缺失、改写或顺序有误，请核对 dialogue。',
    'en-US': 'The writer changed the original dialogue.',
    'ja-JP': '元の台詞と順序を確認してください。',
    'ko-KR': '원래 대사와 순서를 확인하세요.',
  },
  'Missing scene in shot #.': {
    'zh-CN': '第 # 镜缺少画面描述，请检查 scene。',
    'en-US': 'Missing scene in shot #.',
    'ja-JP': 'カット # の scene を確認してください。',
    'ko-KR': '#번 장면의 scene을 확인하세요.',
  },
  'Missing storyEvent in shot #.': {
    'zh-CN': '第 # 镜缺少 storyEvent，请确认模型逐镜引用了原文。',
    'en-US': 'Missing storyEvent in shot #.',
    'ja-JP': 'カット # に storyEvent がありません。',
    'ko-KR': '#번 장면에 storyEvent가 없습니다.',
  },
  'Event does not match the original plot in shot #.': {
    'zh-CN': '第 # 镜的事件与原文或顺序不符，请核对 storyEvent。',
    'en-US': 'Event does not match the original plot in shot #.',
    'ja-JP': 'カット # の出来事と原文の順序を確認してください。',
    'ko-KR': '#번 장면의 사건과 원문 순서를 확인하세요.',
  },
  'Invalid durationSec in shot #.': {
    'zh-CN': '第 # 镜时长缺失或无效，请将 durationSec 设为 1 至 15 的整数。',
    'en-US': 'Invalid durationSec in shot #.',
    'ja-JP': 'カット # の秒数を 1～15 の整数にしてください。',
    'ko-KR': '#번 장면의 길이를 1~15초 정수로 설정하세요.',
  },
  'Storyboard timing does not match shot #.': {
    'zh-CN': '第 # 镜时长与指定值不符，请核对分镜时长。',
    'en-US': 'Storyboard timing does not match shot #.',
    'ja-JP': 'カット # の秒数を確認してください。',
    'ko-KR': '#번 장면의 길이를 확인하세요.',
  },
  'Storyboard timing does not match the specified plan. Regenerate or revise the timing.': {
    'zh-CN': '分镜时长与计划不符，请核对各镜秒数和总时长。',
    'en-US': 'Storyboard timing does not match the specified plan. Regenerate or revise the timing.',
    'ja-JP': '各カットの秒数と合計を確認してください。',
    'ko-KR': '각 장면의 길이와 총 시간을 확인하세요.',
  },
};

export function storyboardMessage(raw: string, locale: Locale) {
  const shot = raw.match(/ shot (\d+)\.$/);
  const key = shot ? raw.replace(/\d+\.$/, '#.') : raw;
  return Object.hasOwn(messages, key) ? messages[key][locale].replace('#', shot?.[1] ?? '') : undefined;
}
