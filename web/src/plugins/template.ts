/** 插件 action 的模板占位：固定语法 `{{input:<id>}}`，缺失的 key 替换为空串。 */
const INPUT_RE = /\{\{input:([a-zA-Z0-9_-]+)\}\}/g

/** 消息上下文占位 `{{message}}`：messageAction 点击时用所在消息内容替换。 */
const MESSAGE_RE = /\{\{message\}\}/g
const MAX_MESSAGE_CHARS = 20000

export function renderTemplate(text: string, values: Record<string, string>): string {
  return String(text ?? '').replace(INPUT_RE, (_m, key: string) => values[key] ?? '')
}

/** 把 `{{message}}` 替换为消息内容；上下文缺省时原样返回，超长截断到 20000 字。 */
export function renderMessageTemplate(text: string, message?: string): string {
  if (message === undefined) return String(text ?? '')
  const clipped = message.length > MAX_MESSAGE_CHARS ? message.slice(0, MAX_MESSAGE_CHARS) : message
  return String(text ?? '').replace(MESSAGE_RE, () => clipped)
}
