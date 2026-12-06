/** 把 Markdown 解析为结构化块，供 docx / xlsx 生成器复用。 */
import { marked } from 'marked'

export type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'table'; header: string[]; rows: string[][] }
  | { type: 'quote'; text: string }
  | { type: 'hr' }

/** 去掉常见的行内 Markdown 标记，得到纯文本。 */
export function plain(text: string): string {
  return (text || '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
    .trim()
}

/** 解析 Markdown 为块列表（标题/段落/列表/代码/表格/引用/分割线）。 */
export function parseBlocks(md: string): Block[] {
  const tokens = marked.lexer(md || '') as unknown as Array<Record<string, unknown>>
  const out: Block[] = []
  for (const t of tokens) {
    const type = t.type as string
    switch (type) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(t.depth) || 1))
        out.push({ type: 'heading', level, text: plain(String(t.text ?? '')) })
        break
      }
      case 'paragraph': {
        const text = plain(String(t.text ?? ''))
        if (text) out.push({ type: 'paragraph', text })
        break
      }
      case 'list': {
        const items = ((t.items as Array<Record<string, unknown>>) || []).map((it) =>
          plain(String(it.text ?? '')),
        )
        out.push({ type: 'list', ordered: !!t.ordered, items: items.filter(Boolean) })
        break
      }
      case 'code': {
        out.push({ type: 'code', lang: String(t.lang ?? ''), text: String(t.text ?? '') })
        break
      }
      case 'table': {
        const header = ((t.header as Array<Record<string, unknown>>) || []).map((c) => plain(String(c.text ?? '')))
        const rows = ((t.rows as Array<Array<Record<string, unknown>>>) || []).map((r) =>
          r.map((c) => plain(String(c.text ?? ''))),
        )
        // 补齐列宽，避免生成器越界
        const cols = header.length
        const fixed = rows.map((r) => {
          const copy = r.slice(0, cols)
          while (copy.length < cols) copy.push('')
          return copy
        })
        out.push({ type: 'table', header, rows: fixed })
        break
      }
      case 'blockquote': {
        const text = plain(String(t.text ?? ''))
        if (text) out.push({ type: 'quote', text })
        break
      }
      case 'hr': {
        out.push({ type: 'hr' })
        break
      }
      case 'space':
        break
      default: {
        const text = typeof t.text === 'string' ? plain(t.text) : ''
        if (text) out.push({ type: 'paragraph', text })
      }
    }
  }
  return out
}
