import { describe, expect, it } from 'vitest'
import { diffLines, diffStats } from '../src/utils/diff'

const join = (arr: string[]) => arr.join('\n')
const types = (a: string, b: string) => diffLines(a, b).map((c) => c.type)

describe('diffLines：相同文本', () => {
  it('内容一致时全部输出 same', () => {
    const changes = diffLines('a\nb\nc', 'a\nb\nc')
    expect(changes).toEqual([
      { type: 'same', text: 'a' },
      { type: 'same', text: 'b' },
      { type: 'same', text: 'c' },
    ])
    expect(diffStats(changes)).toEqual({ added: 0, removed: 0 })
  })

  it('末尾换行符 / 末尾空行差异视为相同', () => {
    expect(types('a\nb\n', 'a\nb')).toEqual(['same', 'same'])
    expect(types('a\nb', 'a\nb\n')).toEqual(['same', 'same'])
    expect(types('a\nb\n\n\n', 'a\nb')).toEqual(['same', 'same'])
    expect(diffLines('a\nb\n', 'a\nb\n')).toEqual(diffLines('a\nb', 'a\nb'))
  })

  it('中间空行保留，不影响前后行对比', () => {
    expect(types('a\n\nb', 'a\n\nb')).toEqual(['same', 'same', 'same'])
    expect(types('a\n\nb', 'a\nb')).toEqual(['same', 'del', 'same'])
  })
})

describe('diffLines：单行增删', () => {
  it('中间插入一行 → add，保序', () => {
    expect(diffLines('a\nb', 'a\nX\nb')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'add', text: 'X' },
      { type: 'same', text: 'b' },
    ])
  })

  it('中间删除一行 → del，保序', () => {
    expect(diffLines('a\nX\nb', 'a\nb')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'del', text: 'X' },
      { type: 'same', text: 'b' },
    ])
  })

  it('末尾追加 / 截断', () => {
    expect(diffLines('a\nb', 'a\nb\nc')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'same', text: 'b' },
      { type: 'add', text: 'c' },
    ])
    expect(diffLines('a\nb\nc', 'a\nb')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'same', text: 'b' },
      { type: 'del', text: 'c' },
    ])
  })
})

describe('diffLines：中间块替换（LCS 保序）', () => {
  it('公共前后行保留，删除块在前、新增块在后', () => {
    const a = join(['l1', 'l2', 'old1', 'old2', 'l5'])
    const b = join(['l1', 'l2', 'new1', 'new2', 'l5'])
    expect(diffLines(a, b)).toEqual([
      { type: 'same', text: 'l1' },
      { type: 'same', text: 'l2' },
      { type: 'del', text: 'old1' },
      { type: 'del', text: 'old2' },
      { type: 'add', text: 'new1' },
      { type: 'add', text: 'new2' },
      { type: 'same', text: 'l5' },
    ])
  })
})

describe('diffLines：空串与全量替换', () => {
  it('两侧均为空 → 无变更', () => {
    expect(diffLines('', '')).toEqual([])
    expect(diffStats(diffLines('', ''))).toEqual({ added: 0, removed: 0 })
  })

  it('空 → 有内容 → 全 add', () => {
    expect(diffLines('', 'a\nb')).toEqual([
      { type: 'add', text: 'a' },
      { type: 'add', text: 'b' },
    ])
  })

  it('有内容 → 空 → 全 del（末尾换行不影响）', () => {
    expect(diffLines('a\nb\n', '')).toEqual([
      { type: 'del', text: 'a' },
      { type: 'del', text: 'b' },
    ])
  })

  it('完全不同的两段文本 → del 全部旧行再 add 全部新行', () => {
    expect(diffLines('x\ny', '1\n2')).toEqual([
      { type: 'del', text: 'x' },
      { type: 'del', text: 'y' },
      { type: 'add', text: '1' },
      { type: 'add', text: '2' },
    ])
  })
})

describe('diffLines：性能护栏（>2000 行降级）', () => {
  const mk = (prefix: string, n: number) =>
    join(Array.from({ length: n }, (_, i) => `${prefix}${i}`))

  it('任一侧超过 2000 行 → 整文件替换：先 del 全部旧行再 add 全部新行', () => {
    const changes = diffLines(mk('a', 2100), mk('b', 2100))
    expect(changes).toHaveLength(4200)
    const olds = changes.slice(0, 2100)
    const news = changes.slice(2100)
    expect(olds.every((c) => c.type === 'del')).toBe(true)
    expect(news.every((c) => c.type === 'add')).toBe(true)
    expect(olds[0]).toEqual({ type: 'del', text: 'a0' })
    expect(olds[2099]).toEqual({ type: 'del', text: 'a2099' })
    expect(news[0]).toEqual({ type: 'add', text: 'b0' })
  })

  it('仅一侧超限也降级', () => {
    const changes = diffLines('a', mk('b', 2001))
    expect(changes).toEqual([
      { type: 'del', text: 'a' },
      ...Array.from({ length: 2001 }, (_, i) => ({ type: 'add' as const, text: `b${i}` })),
    ])
  })

  it('恰好 2000 行仍走 LCS 路径', () => {
    const changes = diffLines(mk('l', 2000), mk('l', 2000))
    expect(changes).toHaveLength(2000)
    expect(changes.every((c) => c.type === 'same')).toBe(true)
    expect(diffStats(changes)).toEqual({ added: 0, removed: 0 })
  })
})

describe('diffStats', () => {
  it('分别统计 add 与 del 行数', () => {
    const changes = [
      { type: 'same' as const, text: 'a' },
      { type: 'del' as const, text: 'b' },
      { type: 'del' as const, text: 'c' },
      { type: 'add' as const, text: 'x' },
      { type: 'add' as const, text: 'y' },
      { type: 'add' as const, text: 'z' },
    ]
    expect(diffStats(changes)).toEqual({ added: 3, removed: 2 })
  })

  it('空序列返回 0/0', () => {
    expect(diffStats([])).toEqual({ added: 0, removed: 0 })
  })
})
