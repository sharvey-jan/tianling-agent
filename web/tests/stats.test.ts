import { describe, expect, it } from 'vitest'
import { computeUsageStats, STAT_DAYS } from '../src/utils/stats'
import type { Session } from '../src/stores/chat'
import type { Usage } from '../src/api/tianling'

/** 固定"今天"为 2026-12-01 12:00（本地时区），14 天窗口即 11-18 ~ 12-01 */
const NOW = new Date(2026, 11, 1, 12).getTime()
/** 构造 2026 年某月某日某时的本地时间戳 */
const ts = (month: number, day: number, hour = 10) => new Date(2026, month - 1, day, hour).getTime()

const u = (p: number, c: number, estimated?: boolean): Usage =>
  estimated ? { prompt_tokens: p, completion_tokens: c, estimated: true } : { prompt_tokens: p, completion_tokens: c }

function mkSession(id: string, title: string, createdAt: string, messages: Session['messages']): Session {
  return { id, title, createdAt, messages }
}

const dayTokens = (stats: ReturnType<typeof computeUsageStats>, date: string) =>
  stats.byDay.find((d) => d.date === date)?.tokens ?? 0

describe('computeUsageStats · 基础汇总', () => {
  it('多会话多消息：total、msgCount 与按日汇总正确', () => {
    const sessions = [
      mkSession('s1', '会话一', '2026-11-20T08:00:00', [
        { role: 'user', content: '你好' },
        { role: 'assistant', content: '答一', usage: u(100, 50), ts: ts(12, 1, 9) },
        { role: 'assistant', content: '答二', usage: u(200, 30), ts: ts(12, 1, 11) },
        { role: 'assistant', content: '无用量' },
      ]),
      mkSession('s2', '会话二', '2026-11-25T08:00:00', [
        { role: 'assistant', content: '答三', usage: u(1000, 200), ts: ts(11, 30, 15) },
      ]),
    ]
    const stats = computeUsageStats(sessions, NOW)
    expect(stats.total).toBe(150 + 230 + 1200)
    expect(stats.msgCount).toBe(3)
    expect(dayTokens(stats, '12-01')).toBe(380)
    expect(dayTokens(stats, '11-30')).toBe(1200)
  })

  it('无 usage 的消息跳过（user 消息与空 usage 的 assistant 消息都不计）', () => {
    const sessions = [
      mkSession('s1', '会话', '2026-11-20T08:00:00', [
        { role: 'user', content: '问' },
        { role: 'assistant', content: '没有用量' },
        { role: 'assistant', content: '全零用量', usage: u(0, 0), ts: ts(12, 1) },
      ]),
    ]
    const stats = computeUsageStats(sessions, NOW)
    expect(stats.total).toBe(0)
    expect(stats.msgCount).toBe(0)
    expect(stats.bySession).toEqual([])
    expect(stats.estimatedRatio).toBe(0)
  })
})

describe('computeUsageStats · 时间桶与兜底', () => {
  it('无 ts 的消息回退到会话 createdAt 的日期；有 ts 的按 ts 归桶', () => {
    const sessions = [
      mkSession('old', '旧会话', '2026-11-20T08:30:00', [
        { role: 'assistant', content: '旧消息', usage: u(60, 40) }, // 无 ts → 11-20
        { role: 'assistant', content: '新消息', usage: u(10, 10), ts: ts(11, 21, 9) }, // 11-21
      ]),
    ]
    const stats = computeUsageStats(sessions, NOW)
    expect(dayTokens(stats, '11-20')).toBe(100)
    expect(dayTokens(stats, '11-21')).toBe(20)
    expect(stats.total).toBe(120)
  })

  it('createdAt 无效时安全跳过按日归桶，不影响 total', () => {
    const sessions = [
      mkSession('bad', '坏数据', '', [{ role: 'assistant', content: '答', usage: u(50, 50) }]),
    ]
    const stats = computeUsageStats(sessions, NOW)
    expect(stats.total).toBe(100)
    expect(stats.byDay.every((d) => d.tokens === 0)).toBe(true)
  })

  it('14 天窗口：窗口外不计入 byDay，窗口起点当天恰好计入', () => {
    const sessions = [
      mkSession('a', '太早', '2026-11-17T08:00:00', [
        { role: 'assistant', content: '窗口外', usage: u(500, 0), ts: ts(11, 10) }, // 11-10 < 11-18
      ]),
      mkSession('b', '边界', '2026-11-18T00:00:00', [
        { role: 'assistant', content: '窗口起点', usage: u(30, 20), ts: new Date(2026, 10, 18, 0, 0, 0).getTime() },
      ]),
    ]
    const stats = computeUsageStats(sessions, NOW)
    expect(stats.total).toBe(550) // total 不受窗口限制
    expect(stats.byDay.every((d) => d.date === '11-18' ? d.tokens === 50 : d.tokens === 0)).toBe(true)
    // 旧会话即使超出窗口，仍参与会话排行
    expect(stats.bySession.map((s) => s.tokens)).toEqual([500, 50])
  })

  it('byDay 固定输出最近 14 天（含今天），升序排列', () => {
    const stats = computeUsageStats([], NOW)
    expect(stats.byDay.length).toBe(STAT_DAYS)
    expect(stats.byDay[0].date).toBe('11-18')
    expect(stats.byDay[13].date).toBe('12-01')
    expect(stats.byDay.every((d) => d.tokens === 0)).toBe(true)
  })
})

describe('computeUsageStats · 会话排行', () => {
  it('按 tokens 倒序、只列 tokens>0 的会话、最多 10 个', () => {
    const sessions: Session[] = []
    for (let i = 1; i <= 12; i++) {
      sessions.push(
        mkSession(`s${i}`, `会话${i}`, '2026-11-20T08:00:00', [
          { role: 'assistant', content: '答', usage: u(i * 100, 0), ts: ts(12, 1) },
        ]),
      )
    }
    // 零用量的会话不应出现在排行里
    sessions.push(mkSession('zero', '空会话', '2026-11-20T08:00:00', [{ role: 'assistant', content: '无' }]))
    const stats = computeUsageStats(sessions, NOW)
    expect(stats.bySession.length).toBe(10)
    expect(stats.bySession.map((s) => s.tokens)).toEqual([1200, 1100, 1000, 900, 800, 700, 600, 500, 400, 300])
    expect(stats.bySession.every((s) => s.tokens > 0)).toBe(true)
    expect(stats.total).toBe(7800) // total 覆盖全部 12 个会话，不受截断影响
  })

  it('msgCount 统计该会话内有 usage 的消息条数', () => {
    const sessions = [
      mkSession('s1', '会话', '2026-11-20T08:00:00', [
        { role: 'assistant', content: '一', usage: u(10, 10), ts: ts(12, 1) },
        { role: 'assistant', content: '二', usage: u(20, 20), ts: ts(12, 1) },
        { role: 'assistant', content: '三' },
      ]),
    ]
    const stats = computeUsageStats(sessions, NOW)
    expect(stats.bySession[0].msgCount).toBe(2)
    expect(stats.bySession[0].tokens).toBe(60)
  })
})

describe('computeUsageStats · 估算占比', () => {
  it('estimated 消息占比正确（0~1）', () => {
    const sessions = [
      mkSession('s1', '会话', '2026-11-20T08:00:00', [
        { role: 'assistant', content: '一', usage: u(10, 10, true), ts: ts(12, 1) },
        { role: 'assistant', content: '二', usage: u(10, 10, true), ts: ts(12, 1) },
        { role: 'assistant', content: '三', usage: u(10, 10), ts: ts(12, 1) },
        { role: 'assistant', content: '四', usage: u(10, 10), ts: ts(12, 1) },
      ]),
    ]
    expect(computeUsageStats(sessions, NOW).estimatedRatio).toBe(0.5)
  })

  it('全部为估算时占比为 1；无数据时为 0', () => {
    const allEst = [
      mkSession('s1', '会话', '2026-11-20T08:00:00', [
        { role: 'assistant', content: '一', usage: u(10, 10, true), ts: ts(12, 1) },
      ]),
    ]
    expect(computeUsageStats(allEst, NOW).estimatedRatio).toBe(1)
    expect(computeUsageStats([], NOW).estimatedRatio).toBe(0)
  })
})

describe('computeUsageStats · 空数据与容错', () => {
  it('空会话列表返回全零结构', () => {
    const stats = computeUsageStats([], NOW)
    expect(stats.total).toBe(0)
    expect(stats.msgCount).toBe(0)
    expect(stats.bySession).toEqual([])
    expect(stats.estimatedRatio).toBe(0)
    expect(stats.byDay.length).toBe(14)
  })

  it('畸形会话（缺 messages）不抛错', () => {
    const broken = [{ id: 'x', title: '坏', createdAt: '', messages: null }] as unknown as Session[]
    const stats = computeUsageStats(broken, NOW)
    expect(stats.total).toBe(0)
    expect(stats.bySession).toEqual([])
  })
})
