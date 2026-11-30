import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '../src/utils/md'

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
