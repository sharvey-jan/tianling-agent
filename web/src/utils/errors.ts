/**
 * 把内核/网络返回的技术错误翻译成普通用户能看懂、知道下一步怎么做的一句话。
 * 未命中的错误原样返回，避免掩盖问题。
 */
const RULES: { test: RegExp; text: string }[] = [
  {
    test: /未配置.*(API Key|密钥)|no api key|api key (?:is )?(?:missing|empty)|缺少.*key/i,
    text: '还没有配置在线模型的 API Key。打开「设置 → 在线推理」填一个就能用；也可以改用本机的 Ollama。',
  },
  {
    test: /ollama|11434/i,
    text: '本地 Ollama 好像没有启动。可以在「设置 → 本地推理」里点「检测」，或先改用在线模型。',
  },
  {
    test: /401|unauthorized|invalid.*(?:key|token)|incorrect api key|鉴权失败|密钥无效/i,
    text: 'API Key 不正确或已失效，请到「设置 → 在线推理」重新填写。',
  },
  {
    test: /402|403|insufficient|quota|余额|额度|没有权限|permission/i,
    text: '账号额度不足或没有调用权限，请检查模型账号的余额与权限，或换一个厂家试试。',
  },
  {
    test: /429|rate limit|too many requests|请求过于频繁|限流/i,
    text: '请求太频繁或额度用尽，等一会儿再试；也可以在设置里换个厂家。',
  },
  {
    test: /model.*(?:not found|not exist|不存在)|invalid model|404/i,
    text: '当前模型不可用，请在「设置 → 在线推理」里换一个模型再试。',
  },
  {
    test: /context length|maximum context|too many tokens|超出.*(?:长度|上限)/i,
    text: '内容太长，超出了模型的处理上限。新开一个会话，或少带一些附件/知识库内容再试。',
  },
  {
    test: /failed to fetch|networkerror|load failed|network error|econnrefused|connection refused|连接失败|网络/i,
    text: '网络连接失败。请检查网络；如果用了代理，确认代理已开启。',
  },
  {
    test: /timeout|timed out|超时/i,
    text: '请求超时了，可能是网络或服务繁忙，请重试一次。',
  },
  {
    test: /cors|跨域/i,
    text: '请求被浏览器拦截（跨域），请确认「设置」里的服务地址填写正确。',
  },
  {
    test: /50[0234]|server error|服务.*(?:不可用|异常)/i,
    text: '模型服务暂时不可用，稍后重试，或换一个厂家。',
  },
]

export function friendlyError(raw: unknown): string {
  const msg = String(raw ?? '').trim()
  if (!msg) return '出了点问题，请稍后重试。'
  for (const rule of RULES) {
    if (rule.test.test(msg)) return rule.text
  }
  return msg
}
