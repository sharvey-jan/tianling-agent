import { describe, expect, it } from 'vitest'
import { isMarkdownPath, renderMarkdown } from '../src/utils/md'

describe('renderMarkdown 基础渲染', () => {
  it('渲染标题与加粗', () => {
    const html = renderMarkdown('# 标题\n\n**加粗**')
    expect(html).toContain('<h1>')
    expect(html).toContain('<strong>加粗</strong>')
  })

  it('渲染列表与链接', () => {
    const html = renderMarkdown('- 甲\n- 乙\n\n[文档](https://example.com)')
    expect(html).toContain('<li>甲</li>')
    expect(html).toContain('href="https://example.com"')
  })

  it('换行模式（breaks）把单换行渲染为 br', () => {
    const html = renderMarkdown('第一行\n第二行')
    expect(html).toContain('<br')
  })
})

describe('isMarkdownPath', () => {
  it('识别 .md / .markdown（忽略大小写与空白）', () => {
    expect(isMarkdownPath('notes/today.md')).toBe(true)
    expect(isMarkdownPath('README.MARKDOWN')).toBe(true)
    expect(isMarkdownPath(' a/b/c.Md ')).toBe(true)
  })

  it('其他扩展名与无扩展名不识别', () => {
    expect(isMarkdownPath('a.txt')).toBe(false)
    expect(isMarkdownPath('md')).toBe(false)
    expect(isMarkdownPath('a.md.bak')).toBe(false)
  })
})

describe('renderMarkdown 代码块工具条', () => {
  it('默认不注入工具条（导出场景保持干净）', () => {
    const html = renderMarkdown('```js\nconst a = 1\n```')
    expect(html).not.toContain('code-block')
    expect(html).not.toContain('data-code-action')
  })

  it('开启 codeTools 后包裹代码块并带预览/复制按钮', () => {
    const html = renderMarkdown('```html\n<h1>hi</h1>\n```', { codeTools: true })
    expect(html).toContain('class="code-block"')
    expect(html).toContain('data-lang="html"')
    expect(html).toContain('data-code-action="preview"')
    expect(html).toContain('data-code-action="copy"')
    expect(html).toContain('<span class="code-lang">html</span>')
    expect(html).toContain('language-html')
  })

  it('非 HTML 语言只提供复制，不提供预览', () => {
    for (const lang of ['python', 'js', 'go', 'json', 'bash', 'md']) {
      const html = renderMarkdown('```' + lang + '\ncode here\n```', { codeTools: true })
      expect(html, lang).toContain('data-code-action="copy"')
      expect(html, lang).not.toContain('data-code-action="preview"')
    }
  })

  it('无语言标注时显示「代码」并保留内容', () => {
    const html = renderMarkdown('```\nplain text\n```', { codeTools: true })
    expect(html).toContain('<span class="code-lang">代码</span>')
    expect(html).toContain('plain text')
  })

  it('代码内容中的 HTML 仍被转义', () => {
    const html = renderMarkdown('```html\n<script>alert(1)</script>\n```', { codeTools: true })
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;')
  })
})

describe('renderMarkdown 数学公式（KaTeX）', () => {
  it('渲染行内公式 $…$ 与 \\(…\\)', () => {
    const html = renderMarkdown('质能方程 $E = mc^2$ 以及 \\(a^2 + b^2 = c^2\\)。')
    expect(html).toContain('class="katex"')
    expect(html).not.toContain('katex-error')
    expect(html).not.toContain('$E = mc^2$')
    expect(html).not.toContain('\\(a^2')
    expect(html).not.toContain('tl-math-block')
  })

  it('渲染块级公式 $$…$$ 与 \\[…\\]', () => {
    const html = renderMarkdown('$$\n\\frac{a}{b}\n$$\n\n\\[x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}\\]')
    expect(html).toContain('katex-display')
    expect(html).toContain('tl-math-block')
    expect(html).not.toContain('$$')
    expect(html).not.toContain('\\[')
  })

  it('金额等非公式文本不被误判', () => {
    const html = renderMarkdown('价格是 $5 和 $10，共 $100 元')
    expect(html).not.toContain('katex')
    expect(html).toContain('$5 和 $10')
  })

  it('代码块与行内代码中的 $ 不渲染为公式', () => {
    const html = renderMarkdown('行内 `$x$`\n\n```js\nconst a = "$y$"\n```')
    expect(html).not.toContain('katex')
    expect(html).toContain('<code>$x$</code>')
    expect(html).toContain('$y$')
  })

  it('定界符不成对（流式输出到一半）时按文本显示', () => {
    const html = renderMarkdown('正在输入 $E = mc')
    expect(html).not.toContain('katex')
    expect(html).toContain('$E = mc')
  })

  it('语法错误的公式不抛错，公式中的标签与危险协议不会注入', () => {
    expect(() => renderMarkdown('$\\frac{1}{$')).not.toThrow()
    const html = renderMarkdown('$<script>alert(1)</script>$ 与 $\\href{javascript:alert(1)}{x}$')
    expect(html).not.toContain('<script')
    expect(html).not.toMatch(/javascript:/i)
  })
})

describe('renderMarkdown 消毒', () => {
  it('剥离 script 标签及内容', () => {
    const html = renderMarkdown('前文<script>alert(1)</script>后文')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('alert(1)')
    expect(html).toContain('前文')
    expect(html).toContain('后文')
  })

  it('剥离 iframe/object/embed/form 等危险标签', () => {
    const html = renderMarkdown('<iframe src="https://evil.com"></iframe><object></object><embed><form>')
    expect(html).not.toMatch(/iframe|object|embed|form/i)
  })

  it('剥离事件属性（带引号/裸值）', () => {
    const html = renderMarkdown('<img src="x" onerror="alert(1)"><div onclick=go()>t</div>')
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('onclick')
    expect(html).toContain('t')
  })

  it('剥离 javascript: / vbscript: / data:text/html 协议', () => {
    const html = renderMarkdown('[a](javascript:alert(1)) [b](vbscript:x) [c](data:text/html,<h1>)')
    expect(html).not.toMatch(/javascript:/i)
    expect(html).not.toMatch(/vbscript:/i)
    expect(html).not.toMatch(/data:text\/html/i)
  })

  it('链接强制 rel=noopener noreferrer，target 统一 _blank', () => {
    const html = renderMarkdown('[文档](https://example.com)')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })
})
