const zh = {
  request: {
    title: '请求详情', endpoint: '接口', requested: '请求模型', returned: '返回模型', provider: '实际服务商',
    requestId: '请求 ID', generationId: '生成 ID', code: '错误码', providerCode: '服务商错误码',
    type: '错误类型', limit: '限制来源', parameters: '发送参数', user: '本轮用户原文', cost: '费用（美元）',
  },
  errors: {
    forbidden: '访问被拒，具体原因未知。请按时间或请求 ID 查看 OpenRouter 日志。',
    permission: '访问权限不足。请检查模型及工作区权限。', expired: '密钥已过期，请在设置中更新。',
    moderation: '内容审核未通过，请核对服务商内容政策。', refusal: '模型拒绝回答，请核对模型的使用规则。',
    guardrail: '请求被安全规则拦截，请联系工作区管理员核对规则。', server: '上游服务异常，请稍后再试。',
    workspace: '工作区预算已用尽，请核对预算和重置时间。', keyLimit: '密钥用量已达上限，请核对限额和重置时间。',
    guardrailBudget: '已达到安全规则的预算上限，请联系工作区管理员。',
  },
};

const en: typeof zh = {
  request: {
    title: 'Request details', endpoint: 'Endpoint', requested: 'Requested model', returned: 'Returned model', provider: 'Provider',
    requestId: 'Request ID', generationId: 'Generation ID', code: 'Error code', providerCode: 'Provider code',
    type: 'Error type', limit: 'Limit source', parameters: 'Submitted parameters', user: 'Current user message', cost: 'Cost (USD)',
  },
  errors: {
    forbidden: 'Access denied for an unknown reason. Check OpenRouter logs by time or request ID.',
    permission: 'Permission denied. Check model and workspace access.', expired: 'Key expired. Update it in Settings.',
    moderation: 'Content blocked. Review the provider policy.', refusal: 'The model declined. Review its usage rules.',
    guardrail: 'A guardrail blocked this request. Check policy with your administrator.', server: 'Upstream error. Try later.',
    workspace: 'Workspace budget reached. Check the reset date.', keyLimit: 'Key limit reached. Check the reset date.',
    guardrailBudget: 'Guardrail budget reached. Contact your administrator.',
  },
};

export const requestCopy = { 'zh-CN': zh, 'en-US': en, 'ja-JP': en, 'ko-KR': en };
