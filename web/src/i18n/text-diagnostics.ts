const zh = {
  request: {
    at: '请求时间（UTC）', ray: 'CF-Ray', phase: '错误阶段', body: '响应正文',
    fragments: '上游片段（未经验证，… 表示省略）', reasons: '上游原因码', status: '上游状态',
    unverified: '上游消息（未经验证）', message: '上游错误消息', present: '有（已隐藏）', absent: '无', rawKind: '服务商错误正文',
    providerStatus: '服务商状态', blockReason: '拦截原因', guardrail: 'OpenRouter 安全规则', blocked: '已拦截',
    phases: { http: '上游 HTTP 错误', response: '响应内错误', stream: '流内错误' },
    kinds: { json: 'JSON', invalid: 'JSON 不完整或无效', empty: '空', html: 'HTML 页面', text: '纯文本',
      oversize: '超过 64 KiB，已停止读取', unreadable: '读取失败' },
    title: '请求详情', endpoint: '接口', requested: '请求模型', returned: '返回模型', provider: '实际服务商',
    requestId: '请求 ID', generationId: '生成 ID', code: '错误码', providerCode: '服务商错误码',
    type: '错误类型', limit: '限制来源', parameters: '发送参数', user: '本轮用户原文', cost: '费用（美元）',
  },
  errors: {
    forbidden: '上游拒绝了请求，未识别出具体原因。请展开请求详情，按时间或请求 ID 核对 OpenRouter 日志。',
    region: '上游不支持当前地区访问。请核对服务商的地区可用性。',
    permission: '上游拒绝访问。请检查模型权限和工作区安全规则。', expired: '密钥已过期，请在设置中更新。',
    moderation: '内容审核未通过，请核对服务商内容政策。', refusal: '模型拒绝回答，请核对模型的使用规则。',
    guardrail: '请求被安全规则拦截，请联系工作区管理员核对规则。', server: '上游服务异常，请稍后再试。',
    workspace: '工作区预算已用尽，请核对预算和重置时间。', keyLimit: '密钥用量已达上限，请核对限额和重置时间。',
    guardrailBudget: '已达到安全规则的预算上限，请联系工作区管理员。',
  },
};

const en: typeof zh = {
  request: {
    at: 'Request time (UTC)', ray: 'CF-Ray', phase: 'Failure stage', body: 'Response body',
    fragments: 'Upstream excerpts (unverified, … marks omissions)', reasons: 'Reason codes', status: 'Upstream status',
    unverified: 'Upstream message (unverified)', message: 'Upstream message', present: 'Present (hidden)', absent: 'Absent', rawKind: 'Provider error body',
    providerStatus: 'Provider status', blockReason: 'Block reason', guardrail: 'OpenRouter guardrail', blocked: 'Blocked',
    phases: { http: 'Upstream HTTP error', response: 'Response error', stream: 'Stream error' },
    kinds: { json: 'JSON', invalid: 'Invalid or incomplete JSON', empty: 'Empty', html: 'HTML page', text: 'Plain text',
      oversize: 'Stopped reading at 64 KiB', unreadable: 'Read failed' },
    title: 'Request details', endpoint: 'Endpoint', requested: 'Requested model', returned: 'Returned model', provider: 'Provider',
    requestId: 'Request ID', generationId: 'Generation ID', code: 'Error code', providerCode: 'Provider code',
    type: 'Error type', limit: 'Limit source', parameters: 'Submitted parameters', user: 'Current user message', cost: 'Cost (USD)',
  },
  errors: {
    forbidden: 'The upstream service denied access. Open request details and check OpenRouter logs by time or request ID.',
    region: 'Access is unavailable in this region. Check which locations the provider supports.',
    permission: 'Access denied. Check model permissions and workspace guardrails.', expired: 'Key expired. Update it in Settings.',
    moderation: 'Content blocked. Review the provider policy.', refusal: 'The model declined. Review its usage rules.',
    guardrail: 'A guardrail blocked this request. Check policy with your administrator.', server: 'Upstream error. Try later.',
    workspace: 'Workspace budget reached. Check the reset date.', keyLimit: 'Key limit reached. Check the reset date.',
    guardrailBudget: 'Guardrail budget reached. Contact your administrator.',
  },
};

export const requestCopy = { 'zh-CN': zh, 'en-US': en, 'ja-JP': en, 'ko-KR': en };
