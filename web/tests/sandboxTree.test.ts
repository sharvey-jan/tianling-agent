import { describe, expect, it } from 'vitest'
import { buildSandboxTree, flattenTree, joinSandboxPath, type SandboxNode } from '../src/utils/sandboxTree'
import type { SandboxEntry } from '../src/api/tianling'

function names(nodes: SandboxNode[]): string[] {
  return nodes.map((n) => n.name)
}

/** 递归找节点（按绝对路径） */
function find(nodes: SandboxNode[], path: string): SandboxNode | undefined {
  return flattenTree(nodes).find((n) => n.path === path)
}

const ent = (path: string, extra: Partial<SandboxEntry> = {}): SandboxEntry => ({
  path,
  ...extra,
})

describe('joinSandboxPath', () => {
  it('根为 / 时不产生双斜杠', () => {
    expect(joinSandboxPath('/', 'docs/a.md')).toBe('/docs/a.md')
    expect(joinSandboxPath('/', '/docs/a.md')).toBe('/docs/a.md')
  })
  it('子目录根正确拼接并清理前导斜杠', () => {
    expect(joinSandboxPath('/docs', 'a.md')).toBe('/docs/a.md')
    expect(joinSandboxPath('/docs', '/a.md')).toBe('/docs/a.md')
    expect(joinSandboxPath('/docs', '')).toBe('/docs')
  })
})

describe('buildSandboxTree', () => {
  it('空列表返回空树', () => {
    expect(buildSandboxTree('/', [])).toEqual([])
  })

  it('扁平条目组树：目录在前按名排序，文件字段透传', () => {
    const tree = buildSandboxTree('/', [
      ent('report.md', { size: 12, updatedAt: '2026-01-02T03:04:05Z' }),
      ent('zebra.txt', { size: 3 }),
      ent('assets/logo.png', { size: 9, updatedAt: '2026-02-03T00:00:00Z' }),
      ent('assets', { isDir: true, updatedAt: '2026-02-01T00:00:00Z' }),
    ])
    // 目录在前，同级按名排序：assets < report.md < zebra.txt
    expect(names(tree)).toEqual(['assets', 'report.md', 'zebra.txt'])
    const assets = find(tree, '/assets')!
    expect(assets.isDir).toBe(true)
    expect(assets.children.map((c) => c.path)).toEqual(['/assets/logo.png'])
    const logo = find(tree, '/assets/logo.png')!
    expect(logo.isDir).toBe(false)
    expect(logo.size).toBe(9)
    expect(logo.updatedAt).toBe('2026-02-03T00:00:00Z')
    expect(find(tree, '/report.md')!.size).toBe(12)
  })

  it('多层嵌套逐级下钻，绝对路径与层级正确', () => {
    const tree = buildSandboxTree('/', [
      ent('a/b/c/deep.md', { size: 5 }),
      ent('a/note.md', { size: 6 }),
      ent('top.md', { size: 7 }),
    ])
    const a = find(tree, '/a')!
    expect(a.isDir).toBe(true)
    expect(names(a.children)).toEqual(['b', 'note.md'])
    expect(names(find(tree, '/a/b')!.children)).toEqual(['c'])
    expect(names(find(tree, '/a/b/c')!.children)).toEqual(['deep.md'])
    expect(find(tree, '/a/b/c/deep.md')!.size).toBe(5)
  })

  it('条目缺失中间目录时自动补建目录节点', () => {
    const tree = buildSandboxTree('/', [ent('x/y/z.txt')])
    const x = find(tree, '/x')!
    expect(x.isDir).toBe(true)
    expect(find(tree, '/x/y')!.isDir).toBe(true)
    expect(find(tree, '/x/y/z.txt')!.path).toBe('/x/y/z.txt')
  })

  it('子目录为根列出时使用该根拼接路径', () => {
    const tree = buildSandboxTree('/docs', [ent('readme.md', { size: 4 }), ent('src', { isDir: true })])
    expect(names(tree)).toEqual(['src', 'readme.md'])
    expect(find(tree, '/docs/readme.md')!.size).toBe(4)
    expect(find(tree, '/docs/src')!.path).toBe('/docs/src')
  })

  it('目录 size 汇总其子树内全部文件大小', () => {
    const tree = buildSandboxTree('/', [
      ent('docs/a.md', { size: 10 }),
      ent('docs/sub/b.md', { size: 5 }),
      ent('docs', { isDir: true }),
      ent('top.txt', { size: 7 }),
    ])
    expect(find(tree, '/docs')!.size).toBe(15)
    expect(find(tree, '/docs/sub')!.size).toBe(5)
    expect(find(tree, '/docs/a.md')!.size).toBe(10)
    expect(find(tree, '/top.txt')!.size).toBe(7)
  })

  it('flattenTree 深度优先收集全部节点', () => {
    const tree = buildSandboxTree('/', [ent('a/b.txt'), ent('c.txt')])
    const paths = flattenTree(tree).map((n) => n.path)
    expect(paths).toEqual(['/a', '/a/b.txt', '/c.txt'])
  })
})
