/** 轻量 Markdown 渲染：marked + KaTeX 数学公式 + 消毒（剥离脚本/危险标签/事件属性/危险协议）。 */
import { marked, type Tokens } from 'marked'
import katex from 'katex'

marked.setOptions({ breaks: true, gfm: true })

// ---- 数学公式（KaTeX）----
// 块级：$$…$$、\[…\]；行内：$…$、\(…\)。代码块与行内代码里的 $ 不受影响。
// 单美元遵循 Pandoc / GitHub 规则：开闭 $ 两侧不留空白、闭合 $ 后不紧跟数字，
// 避免把「$5 和 $10」这类金额当成公式。定界符不成对（流式输出到一半）时按普通文本处理。

interface MathToken extends Tokens.Generic {
  text: string
  display: boolean
}

/** 多个标记里最早出现的位置（都没有时为 -1） */
function earliest(src: string, ...marks: string[]): number {
  let idx = -1
  for (const m of marks) {
    const i = src.indexOf(m)
    if (i >= 0 && (idx < 0 || i < idx)) idx = i
  }
  return idx
}

const mathBlock = {
  name: 'mathBlock',
  level: 'block' as const,
  start(src: string) {
    return earliest(src, '$$', '\\[')
  },
  tokenizer(src: string): MathToken | undefined {
    const m =
      /^\$\$[ \t]*\n?([\s\S]+?)\n?[ \t]*\$\$[ \t]*(?:\n+|$)/.exec(src) ??
      /^\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/.exec(src)
    if (!m) return undefined
    return { type: 'mathBlock', raw: m[0], text: m[1].trim(), display: true }
  },
  renderer(token: Tokens.Generic) {
    return renderMath(token as MathToken)
  },
}

const mathInline = {
  name: 'mathInline',
  level: 'inline' as const,
  start(src: string) {
    return earliest(src, '$', '\\(')
  },
  tokenizer(src: string): MathToken | undefined {
    let m = /^\$\$([\s\S]+?)\$\$/.exec(src)
    if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: true }
    m = /^\\\(([\s\S]+?)\\\)/.exec(src)
    if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: false }
    m = /^\$((?:\\.|[^\\$\n])+?)\$/.exec(src)
    if (!m || /^\s|\s$/.test(m[1]) || /^\d/.test(src.slice(m[0].length))) return undefined
    return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: false }
  },
  renderer(token: Tokens.Generic) {
    return renderMath(token as MathToken)
  },
}

marked.use({ extensions: [mathBlock, mathInline] })

/**
 * 用 KaTeX 渲染公式。语法错误时 KaTeX 以红色原文提示（不抛错），
 * 渲染本身异常时回退为转义后的源码，保证消息照常显示。
 */
function renderMath(token: MathToken): string {
  let html: string
  try {
    html = katex.renderToString(token.text, { displayMode: token.display, throwOnError: false, strict: 'ignore' })
  } catch {
    html = escapeHtml(token.text)
  }
  return `<span class="tl-math${token.display ? ' tl-math-block' : ''}">${html}</span>`
}

export interface RenderOptions {
  /** 为代码块加上「预览 / 复制」工具条（仅聊天界面使用，导出时关闭） */
  codeTools?: boolean
}

export function renderMarkdown(src: string, opts?: RenderOptions): string {
  const html = marked.parse(src ?? '', { async: false }) as string
  const clean = sanitize(html)
  return opts?.codeTools ? enhanceCodeBlocks(clean) : clean
}

/** 判断文件名 / 路径是否为 Markdown（.md / .markdown，忽略大小写）。 */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(String(path || '').trim())
}

/**
 * 给代码块套上带「预览 / 复制」按钮的头部。
 * 按钮通过 data-code-action 标记，由使用方做事件委托处理。
 */
function enhanceCodeBlocks(html: string): string {
  return html.replace(
    /<pre><code(?: class="language-([^"]+)")?>([\s\S]*?)<\/code><\/pre>/g,
    (_m, lang: string | undefined, code: string) => {
      const name = (lang || '').trim()
      const label = name || '代码'
      // 仅 HTML 代码提供「预览」，其余语言只保留复制
      const previewable = /^(html|htm)$/i.test(name)
      const previewBtn = previewable
        ? `<button type="button" class="code-btn" data-code-action="preview">预览</button>`
        : ''
      return (
        `<div class="code-block" data-lang="${escapeAttr(name)}">` +
        `<div class="code-head">` +
        `<span class="code-lang">${escapeHtml(label)}</span>` +
        `<span class="code-acts">` +
        previewBtn +
        `<button type="button" class="code-btn" data-code-action="copy">复制</button>` +
        `</span></div>` +
        `<pre><code${name ? ` class="language-${escapeAttr(name)}"` : ''}>${code}</code></pre>` +
        `</div>`
      )
    },
  )
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;')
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
