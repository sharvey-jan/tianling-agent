/**
 * Token 用量统计：把会话里的 usage 数据汇总为「按会话 / 按日」两个维度。
 * 纯函数、不依赖 Pinia，方便单测。
 */
import type { Session } from '../stores/chat'
import { usageTotal } from './format'

/** 按会话汇总的一行 */
export interface SessionUsage {
  id: string
  title: string
  /** 该会话所有 assistant 消息 usage 之和 */
  tokens: number
  /** 有 usage 的消息条数 */
  msgCount: number
}

/** 按日汇总的一行（本地时区，MM-DD） */
export interface DayUsage {
  date: string
  tokens: number
}

export interface UsageStats {
  bySession: SessionUsage[]
  byDay: DayUsage[]
  /** 全部 usage 的 token 总和（不受 14 天窗口限制） */
  total: number
  /** 有 usage 的 assistant 消息条数 */
  msgCount: number
  /** 估算用量消息占比（0~1，无数据为 0） */
  estimatedRatio: number
}

const DAY_MS = 86_400_000
/** 按日统计窗口：最近 14 天（含今天） */
export const STAT_DAYS = 14

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 某天的零点时间戳（本地时区） */
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/**
 * 消息归属日期（当天零点的时间戳）：优先读消息自己的 ts（发送时记录），
 * 旧持久化消息没有 ts 时回退到会话 createdAt，保证历史数据也能落到某一天的桶里。
 */
function msgDay(m: Session['messages'][number], s: Session): number | null {
  const raw = typeof m.ts === 'number' && m.ts > 0 ? m.ts : s.createdAt
  if (!raw) return null
  const d = new Date(raw)
  return isNaN(d.getTime()) ? null : dayStart(d)
}

/**
 * 汇总所有会话的 token 用量。
 * @param now 14 天窗口的时间基准（默认当前时间，测试可注入固定值）
 */
export function computeUsageStats(sessions: Session[], now: number = Date.now()): UsageStats {
  // 预生成最近 14 天（含今天）的日桶，键为当天零点时间戳（避免跨年时 MM-DD 撞名）
  const todayStart = dayStart(new Date(now))
  const windowStart = todayStart - (STAT_DAYS - 1) * DAY_MS
  const order: number[] = []
  const byDay = new Map<number, number>()
  for (let t = windowStart; t <= todayStart; t += DAY_MS) {
    order.push(t)
    byDay.set(t, 0)
  }

  let total = 0
  let msgCount = 0
  let estimated = 0
  const perSession: SessionUsage[] = []

  for (const s of sessions) {
    if (!s || !Array.isArray(s.messages)) continue
    let tokens = 0
    let count = 0
    for (const m of s.messages) {
      if (!m || m.role !== 'assistant' || !m.usage) continue
      const t = usageTotal(m.usage)
      if (t <= 0) continue
      tokens += t
      count++
      total += t
      msgCount++
      if (m.usage.estimated) estimated++

      // 旧消息（无 ts）落到会话创建日的桶；窗口外（超过 14 天）不计入按日图
      const day = msgDay(m, s)
      if (day !== null && byDay.has(day)) byDay.set(day, (byDay.get(day) || 0) + t)
    }
    if (tokens > 0) perSession.push({ id: s.id, title: s.title, tokens, msgCount: count })
  }

  return {
    bySession: perSession.sort((a, b) => b.tokens - a.tokens).slice(0, 10),
    byDay: order.map((t) => {
      const d = new Date(t)
      return { date: `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`, tokens: byDay.get(t) || 0 }
    }),
    total,
    msgCount,
    estimatedRatio: msgCount ? estimated / msgCount : 0,
  }
}
