import type { Usage } from '../api/tianling'

/** Token 数格式化：≥1000 显示 k（一位小数，去掉无意义的 .0），如 1234 → 1.2k。 */
export function fmtTokens(n: number | undefined | null): string {
  if (!n || n <= 0) return ''
  if (n >= 1000) {
    const k = n / 1000
    const s = k >= 100 ? String(Math.round(k)) : k.toFixed(1).replace(/\.0$/, '')
    return `${s}k`
  }
  return String(n)
}

/** 文件大小格式化：<1024 显示 B，<1MB 显示一位小数 KB，否则一位小数 MB。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** 一条用量记录的 token 总数（输入 + 输出）。 */
export function usageTotal(u?: Usage | null): number {
  return u ? (u.prompt_tokens || 0) + (u.completion_tokens || 0) : 0
}
