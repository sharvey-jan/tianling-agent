/**
 * 行级文本 diff（沙箱文件版本历史对比用）。
 * LCS 动态规划，O(n*m)——沙箱文件不会太大，可接受；
 * 性能护栏：任一侧超过 2000 行时降级为「整文件替换」粗粒度 diff。
 */

export type DiffLineType = 'same' | 'add' | 'del'

export interface DiffLine {
  /** same：两边都有；add：仅新文本有（绿色）；del：仅旧文本有（红色） */
  type: DiffLineType
  text: string
}

/** 超过该行数即放弃 LCS，退化为整文件替换，避免 O(n*m) 爆内存/卡顿 */
const MAX_LCS_LINES = 2000

/** 按 \n 切分并去掉末尾空行（忽略「文件末尾有没有换行符」的差异） */
function splitLines(text: string): string[] {
  const lines = text.split('\n')
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * 对比两段文本，输出保序的行级变更序列。
 * 替换场景下删除块在前、新增块在后；空串与末尾换行差异视为相同。
 */
export function diffLines(a: string, b: string): DiffLine[] {
  const oldLines = splitLines(a)
  const newLines = splitLines(b)
  if (!oldLines.length && !newLines.length) return []

  // 性能护栏：超大文件降级为整文件替换（先全部旧行 del，再全部新行 add）
  if (oldLines.length > MAX_LCS_LINES || newLines.length > MAX_LCS_LINES) {
    return [
      ...oldLines.map((text): DiffLine => ({ type: 'del', text })),
      ...newLines.map((text): DiffLine => ({ type: 'add', text })),
    ]
  }

  // LCS DP：table[i][j] = old[i..] 与 new[j..] 的最长公共子序列长度
  const n = oldLines.length
  const m = newLines.length
  const w = m + 1
  const table = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * w + j] =
        oldLines[i] === newLines[j]
          ? table[(i + 1) * w + j + 1] + 1
          : Math.max(table[(i + 1) * w + j], table[i * w + j + 1])
    }
  }

  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      out.push({ type: 'same', text: oldLines[i] })
      i++
      j++
    } else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) {
      // 平局时优先删除：让替换场景输出为连续的 del 块 + add 块
      out.push({ type: 'del', text: oldLines[i] })
      i++
    } else {
      out.push({ type: 'add', text: newLines[j] })
      j++
    }
  }
  while (i < n) out.push({ type: 'del', text: oldLines[i++] })
  while (j < m) out.push({ type: 'add', text: newLines[j++] })
  return out
}

/** 统计新增 / 删除行数 */
export function diffStats(changes: readonly DiffLine[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const c of changes) {
    if (c.type === 'add') added++
    else if (c.type === 'del') removed++
  }
  return { added, removed }
}
