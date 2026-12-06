/** 沙箱文件树：把内核返回的扁平条目列表组装成树，供 SandboxPanel 等文件浏览器使用。 */

import type { SandboxEntry } from '../api/tianling'

/** 树节点：绝对路径唯一标识一个节点 */
export interface SandboxNode {
  /** 显示名（路径最后一段；根的直接子项即文件/目录名） */
  name: string
  /** 沙箱内绝对路径（以 / 开头），用于打开/删除/新建 */
  path: string
  isDir: boolean
  /** 字节数：文件为自身内容大小，目录为其下全部文件大小之和 */
  size: number
  /** 最近更新时间（RFC3339，可能为空） */
  updatedAt: string
  children: SandboxNode[]
}

/** 拼接沙箱绝对路径：root 为 "/" 时不产生双斜杠 */
export function joinSandboxPath(root: string, rel: string): string {
  const clean = rel.replace(/^\/+/, '')
  if (!clean) return root
  return root === '/' ? '/' + clean : root + '/' + clean
}

function nameOf(absPath: string): string {
  return absPath.slice(absPath.lastIndexOf('/') + 1)
}

/** 排序：目录在前，同级按名称排序（中文按拼音，含数字时按数值大小） */
function sortNodes(nodes: SandboxNode[]): void {
  nodes.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })
  })
  for (const n of nodes) {
    if (n.isDir) sortNodes(n.children)
  }
}

/**
 * 把扁平条目列表组装为树。
 * @param root 列出时的根目录（一般 "/"）
 * @param entries 内核返回的相对路径条目列表
 * 返回根目录的直接子节点数组（已按「目录在前、按名排序」整理）。
 * 条目缺失的中间目录会自动补建，保证子文件始终可达。
 */
export function buildSandboxTree(root: string, entries: SandboxEntry[]): SandboxNode[] {
  const top: SandboxNode[] = []
  const dirAt = new Map<string, SandboxNode>()

  /** 返回 absDir 的子节点数组；沿途补建缺失的目录节点 */
  function ensureDir(absDir: string, updatedAt = ''): SandboxNode[] {
    if (absDir === root || absDir === '/' || absDir === '') return top
    const parent = absDir.slice(0, absDir.lastIndexOf('/')) || '/'
    const siblings = ensureDir(parent)
    let node = dirAt.get(absDir)
    if (!node) {
      node = { name: nameOf(absDir), path: absDir, isDir: true, size: 0, updatedAt: '', children: [] }
      dirAt.set(absDir, node)
      siblings.push(node)
    }
    if (updatedAt && !node.updatedAt) node.updatedAt = updatedAt
    return node.children
  }

  for (const e of entries) {
    const rel = e.path.replace(/^\/+/, '')
    if (!rel) continue
    const abs = joinSandboxPath(root, rel)
    if (e.isDir) {
      ensureDir(abs, e.updatedAt ?? '')
    } else {
      const parent = abs.slice(0, abs.lastIndexOf('/')) || '/'
      ensureDir(parent).push({
        name: nameOf(abs),
        path: abs,
        isDir: false,
        size: e.size ?? 0,
        updatedAt: e.updatedAt ?? '',
        children: [],
      })
    }
  }

  sortNodes(top)
  // 目录 size 汇总其子树内全部文件大小，便于统计与展示
  const sumSize = (n: SandboxNode): number => {
    if (!n.isDir) return n.size
    n.size = n.children.reduce((sum, c) => sum + sumSize(c), 0)
    return n.size
  }
  for (const n of top) sumSize(n)
  return top
}

/** 深度优先收集树中的全部节点（含目录），供存在性检查等使用 */
export function flattenTree(nodes: SandboxNode[]): SandboxNode[] {
  const out: SandboxNode[] = []
  const walk = (list: SandboxNode[]) => {
    for (const n of list) {
      out.push(n)
      if (n.isDir) walk(n.children)
    }
  }
  walk(nodes)
  return out
}
