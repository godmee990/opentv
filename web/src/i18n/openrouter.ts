import type { OpenRouterStatus } from '../../../shared/types.ts';

export const routerZh = {
  missingCredential: 'OpenRouter 未收到可用凭据（401）。请检查密钥是否已保存，以及代理是否保留认证头。',
  malformed: 'OpenRouter 无法识别认证格式（401）。请核对空格、引号或隐藏字符。',
  wrongProvider: 'OpenRouter 判定密钥属于其他服务（401）。请核对所选供应商。',
  expired: 'OpenRouter 报告密钥已过期（401）。请核对有效期。',
  rejected: 'OpenRouter 未识别该密钥或关联用户（401）。请核对账户中的密钥状态和本机保存的配置。',
  bearerPrefix: '输入中包含 Bearer 前缀。请只填密钥本身。',
  quoted: '密钥带有引号。请去掉引号后再测试。',
  placeholder: '输入的是占位符。请在设置中填写密钥。',
  unauthorized: 'OpenRouter 认证失败（401）。请核对保存的配置和账户状态。',
  network: '未能验证 OpenRouter 响应。请检查网络和代理。',
  timeout: 'OpenRouter 验证超时。请稍后再试。',
  rate: 'OpenRouter 请求过于频繁。请稍后再试。',
  connected: 'OpenRouter 密钥验证通过。尚未验证所选模型的访问权限。',
  forbidden: 'OpenRouter 拒绝访问（403）。请核对账户权限和访问限制。',
  credits: 'OpenRouter 额度不足（402）。请核对余额和密钥限额。',
} satisfies Record<OpenRouterStatus, string>;

export const routerEn = {
  missingCredential: 'OpenRouter received no usable credentials (401). Check the saved key and whether the proxy forwards authorization.',
  malformed: 'OpenRouter could not recognize the credentials (401). Check for spaces, quotes or hidden characters.',
  wrongProvider: 'OpenRouter identified a key for a different provider (401). Check the selected provider.',
  expired: 'OpenRouter reports an expired key (401). Check its expiry date.',
  rejected: 'OpenRouter did not recognize the key or associated user (401). Check the key status and saved settings.',
  bearerPrefix: 'Remove the Bearer prefix and enter only the key.',
  quoted: 'Remove the quotes around the key before testing.',
  placeholder: 'This looks like a placeholder. Enter the key in Settings.',
  unauthorized: 'OpenRouter authentication failed (401). Check the saved configuration and account status.',
  network: 'Could not verify the OpenRouter response. Check your network and proxy.',
  timeout: 'OpenRouter verification timed out. Try again later.',
  rate: 'OpenRouter rate limit reached. Try again later.',
  connected: 'OpenRouter accepted the key. Access to the selected model remains unverified.',
  forbidden: 'OpenRouter denied access (403). Check account permissions and access restrictions.',
  credits: 'Insufficient OpenRouter credits (402). Check your balance and key limit.',
} satisfies Record<OpenRouterStatus, string>;
