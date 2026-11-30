/** 轻量 Markdown 渲染：marked + 消毒（剥离脚本/危险标签/事件属性/危险协议）。 */
import { marked } from 'marked'

marked.setOptions({ breaks: true, gfm: true })

export function renderMarkdown(src: string): string {
  const html = marked.parse(src ?? '', { async: false }) as string
  return sanitize(html)
}

/** 危险标签：连同内容整个剥离（有闭合标签） */
const BLOCK_WITH_CONTENT = /<(script|iframe|object|embed|form|base|link|meta|style)\b[\s\S]*?<\/\1\s*>/gi
/** 危险标签：自闭合或无闭合（只剥标签本身） */
const BLOCK_TAGS = /<\/?(script|iframe|object|embed|form|base|link|meta|style)\b[^>]*>/gi
/** 事件属性：on* = "…" / '…' / 裸值 */
const EVENT_ATTRS = /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
/** 危险协议（data:text/html 无需尾随冒号，marked 可能对后续内容做百分号编码） */
const DANGEROUS_PROTO = /(?:javascript|vbscript)\s*:|data:\s*text\s*\/\s*html/gi

function sanitize(html: string): string {
  let out = html
    .replace(BLOCK_WITH_CONTENT, '')
    .replace(BLOCK_TAGS, '')
    .replace(EVENT_ATTRS, '')
    .replace(DANGEROUS_PROTO, '')

  // 外链安全：统一 target=_blank + rel=noopener noreferrer
  out = out.replace(/<a\b([^>]*)>/gi, (_m, attrs: string) => {
    const a = attrs
      .replace(/\srel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\starget\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .trim()
    return `<a ${a} target="_blank" rel="noopener noreferrer">`
  })
  return out
}
