import { describe, expect, it } from 'vitest'
import { buildSlides } from '../src/utils/deck'

describe('buildSlides', () => {
  it('封面取第一个 h1，h1/h2 分别开新页', () => {
    const md = `# 产品方案

## 背景

背景说明。

## 目标

- 目标一
- 目标二
`
    const slides = buildSlides(md)
    expect(slides).toHaveLength(3)
    expect(slides[0]).toMatchObject({ title: '产品方案' })
    expect(slides[1]).toMatchObject({ title: '背景', bullets: ['背景说明。'] })
    expect(slides[2]).toMatchObject({ title: '目标', bullets: ['目标一', '目标二'] })
  })

  it('h3 降级为「· 」bullet，引用加「引：」前缀', () => {
    const md = `## 小节

### 细节

> 引用一句
`
    const slides = buildSlides(md)
    expect(slides[1].bullets).toEqual(['· 细节', '引：引用一句'])
  })

  it('长段落按句号/分号切分，短段落保持一条', () => {
    const long = `${'甲'.repeat(50)}。${'乙'.repeat(50)}；${'丙'.repeat(50)}。`
    const slides = buildSlides(`## 分段\n\n${long}\n\n短段落。`)
    expect(slides[1].bullets).toHaveLength(4)
    expect(slides[1].bullets?.slice(0, 3)).toEqual([
      `${'甲'.repeat(50)}。`,
      `${'乙'.repeat(50)}；`,
      `${'丙'.repeat(50)}。`,
    ])
    expect(slides[1].bullets?.[3]).toBe('短段落。')
  })

  it('列表嵌套用「— 」缩进前缀', () => {
    const md = `## 列表

- 父项
  - 子项一
  - 子项二
    - 孙项
- 兄弟项
`
    const slides = buildSlides(md)
    expect(slides[1].bullets).toEqual(['父项', '— 子项一', '— 子项二', '— — 孙项', '兄弟项'])
  })

  it('表格单独成页，超过 6 列截断并说明', () => {
    const head = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
    const md = `## 数据

| ${head.join(' | ')} |
| ${head.map(() => '---').join(' | ')} |
| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
`
    const slides = buildSlides(md)
    const tableSlide = slides.find((s) => s.table)
    expect(tableSlide).toBeTruthy()
    expect(tableSlide?.title).toContain('仅显示前 6 列')
    expect(tableSlide?.table?.head).toEqual(['A', 'B', 'C', 'D', 'E', 'F'])
    expect(tableSlide?.table?.rows[0]).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('代码块单独成页，超过 20 行截断并标注总行数', () => {
    const lines = Array.from({ length: 25 }, (_, i) => `line${i + 1}`)
    const md = `## 实现\n\n\`\`\`js\n${lines.join('\n')}\n\`\`\`\n`
    const slides = buildSlides(md)
    const codeSlide = slides.find((s) => s.code)
    expect(codeSlide).toBeTruthy()
    expect(codeSlide?.title).toBe('实现 · 代码')
    const rendered = codeSlide?.code?.split('\n') || []
    expect(rendered).toHaveLength(21)
    expect(rendered[0]).toBe('line1')
    expect(rendered[20]).toBe('…（共 25 行）')
  })

  it('单页 bullets 超过 8 条自动续页', () => {
    const items = Array.from({ length: 10 }, (_, i) => `- 条目${i + 1}`)
    const md = `## 清单\n\n${items.join('\n')}\n`
    const slides = buildSlides(md)
    expect(slides).toHaveLength(3)
    expect(slides[1].title).toBe('清单')
    expect(slides[1].bullets).toHaveLength(8)
    expect(slides[2].title).toBe('清单（续）')
    expect(slides[2].bullets).toEqual(['条目9', '条目10'])
  })

  it('空 Markdown 只产封面', () => {
    expect(buildSlides('')).toEqual([{ title: '天灵回复' }])
    expect(buildSlides('   ', '自定义标题')).toEqual([{ title: '自定义标题' }])
  })
})
