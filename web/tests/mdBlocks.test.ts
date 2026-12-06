import { describe, expect, it } from 'vitest'
import { parseBlocks, plain } from '../src/utils/mdBlocks'

describe('plain', () => {
  it('去掉常见行内标记', () => {
    expect(plain('**粗体** 与 *斜体* 和 `code`')).toBe('粗体 与 斜体 和 code')
    expect(plain('[链接](https://a.com) 与 ![图](x.png)')).toBe('链接 与 图')
    expect(plain('<b>标签</b>')).toBe('标签')
  })
})

describe('parseBlocks', () => {
  const md = `# 标题一

这是段落，含 **重点**。

## 小节

- 甲
- 乙

1. 第一
2. 第二

\`\`\`python
print("hi")
\`\`\`

| 名称 | 数量 |
| --- | --- |
| 苹果 | 3 |

> 引用一句
`
  const blocks = parseBlocks(md)

  it('识别标题层级', () => {
    const h = blocks.filter((b) => b.type === 'heading')
    expect(h.length).toBe(2)
    expect(h[0]).toMatchObject({ level: 1, text: '标题一' })
    expect(h[1]).toMatchObject({ level: 2, text: '小节' })
  })

  it('段落去掉行内标记', () => {
    const p = blocks.find((b) => b.type === 'paragraph')
    expect(p).toMatchObject({ type: 'paragraph', text: '这是段落，含 重点。' })
  })

  it('区分有序与无序列表', () => {
    const lists = blocks.filter((b) => b.type === 'list')
    expect(lists.length).toBe(2)
    expect(lists[0]).toMatchObject({ ordered: false, items: ['甲', '乙'] })
    expect(lists[1]).toMatchObject({ ordered: true, items: ['第一', '第二'] })
  })

  it('保留代码块语言与原文', () => {
    const code = blocks.find((b) => b.type === 'code')
    expect(code).toMatchObject({ lang: 'python', text: 'print("hi")' })
  })

  it('解析表格并保持列数一致', () => {
    const t = blocks.find((b) => b.type === 'table')
    expect(t).toBeTruthy()
    if (t && t.type === 'table') {
      expect(t.header).toEqual(['名称', '数量'])
      expect(t.rows).toEqual([['苹果', '3']])
    }
  })

  it('解析引用', () => {
    expect(blocks.find((b) => b.type === 'quote')).toMatchObject({ text: '引用一句' })
  })
})
