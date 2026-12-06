import { describe, expect, it } from 'vitest'
import {
  CONTEXT,
  SCAN_LIMIT,
  makeSnippet,
  matchSessions,
  searchMessages,
  type SearchableSession,
} from '../src/utils/search'

/** 构造最小会话夹具 */
function sess(
  id: string,
  createdAt: string,
  title: string,
  messages: { role: 'user' | 'assistant'; content: string }[],
): SearchableSession {
  return { id, title, createdAt, messages }
}

describe('默认常量', () => {
  it('扫描上限 2000 条、上下文 40 字', () => {
    expect(SCAN_LIMIT).toBe(2000)
    expect(CONTEXT).toBe(40)
  })
})

describe('makeSnippet', () => {
  it('长文本命中时前后各截取 ~40 字并补省略号', () => {
    const content = 'a'.repeat(50) + '关键结论' + 'b'.repeat(50)
    const snip = makeSnippet(content, '关键结论')
    expect(snip.startsWith('…')).toBe(true)
    expect(snip.endsWith('…')).toBe(true)
    expect(snip).toContain('关键结论')
    // 中段 + 省略号 + 两侧 40 字
    expect(snip.length).toBe(2 + 40 * 2 + 4)
  })

  it('短文本命中不加省略号', () => {
    expect(makeSnippet('你好世界关键结论再见', '关键结论')).toBe('你好世界关键结论再见')
  })

  it('命中词位于开头/结尾时单侧省略号', () => {
    expect(makeSnippet('关键结论' + 'x'.repeat(50), '关键结论')).toBe('关键结论' + 'x'.repeat(40) + '…')
    expect(makeSnippet('x'.repeat(50) + '关键结论', '关键结论')).toBe('…' + 'x'.repeat(40) + '关键结论')
  })

  it('大小写不敏感，片段保留原文大小写', () => {
    const snip = makeSnippet('Hello Vue World', 'vue')
    expect(snip).toBe('Hello Vue World')
  })

  it('未命中与空 query 返回空串', () => {
    expect(makeSnippet('完全无关的内容', '不存在')).toBe('')
    expect(makeSnippet('任意内容', '')).toBe('')
    expect(makeSnippet('任意内容', '   ')).toBe('')
  })

  it('连续空白折叠为单空格', () => {
    expect(makeSnippet('很多   空白 目标词 后文', '目标词')).toBe('很多 空白 目标词 后文')
  })
})

describe('searchMessages', () => {
  it('命中返回完整结果结构（不含 images/orch 等多余字段）', () => {
    const sessions = [
      sess('s1', '2026-01-02T10:00:00Z', '周报讨论', [
        { role: 'user', content: '帮我写一份总结', images: ['data:image/png;base64,xxx'] },
        {
          role: 'assistant',
          content: '好的，季度总结如下',
          orch: { steps: [], activities: [] },
        },
      ]),
    ]
    const hits = searchMessages(sessions, '季度总结')
    expect(hits).toHaveLength(1)
    expect(hits[0]).toEqual({
      sessionId: 's1',
      sessionTitle: '周报讨论',
      msgIndex: 1,
      role: 'assistant',
      snippet: '好的，季度总结如下',
      createdAt: '2026-01-02T10:00:00Z',
    })
  })

  it('大小写不敏感', () => {
    const sessions = [sess('s1', '2026-01-01T00:00:00Z', 't', [{ role: 'user', content: 'I Love Vue3 Framework' }])]
    expect(searchMessages(sessions, 'love vue3')).toHaveLength(1)
    expect(searchMessages(sessions, 'VUE3')).toHaveLength(1)
  })

  it('msgIndex 指向命中消息下标', () => {
    const sessions = [
      sess('s1', '2026-01-01T00:00:00Z', 't', [
        { role: 'user', content: '第一条' },
        { role: 'assistant', content: '第二条' },
        { role: 'user', content: '找到第三条里的暗号' },
      ]),
    ]
    expect(searchMessages(sessions, '暗号')[0].msgIndex).toBe(2)
  })

  it('按会话创建时间倒序排列', () => {
    const sessions = [
      sess('old', '2025-12-01T00:00:00Z', '旧会话', [{ role: 'user', content: '关键词甲' }]),
      sess('new', '2026-01-01T00:00:00Z', '新会话', [{ role: 'user', content: '关键词乙' }]),
    ]
    const hits = searchMessages(sessions, '关键词')
    expect(hits.map((h) => h.sessionId)).toEqual(['new', 'old'])
  })

  it('空 query 或无命中返回 []', () => {
    const sessions = [sess('s1', '2026-01-01T00:00:00Z', 't', [{ role: 'user', content: '内容' }])]
    expect(searchMessages(sessions, '')).toEqual([])
    expect(searchMessages(sessions, '   ')).toEqual([])
    expect(searchMessages(sessions, '不存在词')).toEqual([])
    expect(searchMessages([], '任意')).toEqual([])
  })

  it('性能护栏：默认最多扫描 2000 条消息，最旧会话被牺牲', () => {
    const sessions = [
      // 最旧：100 条都命中，但排在扫描末尾（1500 + 500 用完额度后不再扫描）
      sess('s-old', '2025-01-01T00:00:00Z', '最旧', Array.from({ length: 100 }, () => ({ role: 'user', content: '针找我 x' }))),
      // 中间：600 条，只有前 500 条会被扫描到
      sess('s-mid', '2025-06-01T00:00:00Z', '中间', Array.from({ length: 600 }, (_, i) => ({ role: 'user', content: i < 500 ? '针找我 y' : '占位' }))),
      // 最新：1500 条占位
      sess('s-new', '2026-01-01T00:00:00Z', '最新', Array.from({ length: 1500 }, () => ({ role: 'user', content: '占位' }))),
    ]
    expect(sessions.reduce((n, s) => n + s.messages.length, 0)).toBeGreaterThan(SCAN_LIMIT)
    // 命中范围全部落在扫描窗口内 → 正常返回
    const hits = searchMessages(sessions, '针找我')
    expect(hits).toHaveLength(500)
    // 最旧会话不在扫描窗口内 → 被护栏截断
    const oldHits = searchMessages(sessions, '找不到的词')
    expect(oldHits).toEqual([])
    // 最旧会话里的独有内容同样被截断（唯一命中放进最旧会话，且总会话消息量超过 2000）
    const only = [sess('s-new2', '2026-02-01T00:00:00Z', '新2', Array.from({ length: 2100 }, () => ({ role: 'user', content: '占位' })))]
    const target = sess('s-old2', '2025-01-01T00:00:00Z', '旧2', [{ role: 'user', content: '孤本内容在这里' }])
    expect(searchMessages([...only, target], '孤本内容')).toEqual([])
  })

  it('limit 选项可覆盖默认护栏', () => {
    const sessions = [
      sess('s1', '2026-01-01T00:00:00Z', 't', [
        { role: 'user', content: '甲' },
        { role: 'user', content: '乙' },
        { role: 'user', content: '丙' },
      ]),
      sess('s2', '2025-01-01T00:00:00Z', 't2', [{ role: 'user', content: '目标丙内容' }]),
    ]
    // limit=3：新会话 3 条全部扫描完且无命中，旧会话第 1 条恰好在窗口外 → 被截断
    expect(searchMessages(sessions, '目标丙', { limit: 3 })).toEqual([])
    expect(searchMessages(sessions, '目标丙', { limit: 4 })).toHaveLength(1)
  })

  it('非字符串 content 容错跳过', () => {
    const sessions = [
      sess('s1', '2026-01-01T00:00:00Z', 't', [
        { role: 'user', content: undefined as unknown as string },
        { role: 'assistant', content: '正常内容' },
      ]),
    ]
    const hits = searchMessages(sessions, '正常')
    expect(hits).toHaveLength(1)
    expect(hits[0].msgIndex).toBe(1)
  })
})

describe('matchSessions', () => {
  it('标题包含匹配，大小写不敏感', () => {
    const sessions = [
      sess('s1', '2026-01-01T00:00:00Z', 'Weekly Plan 讨论组', [{ role: 'user', content: '无关' }]),
      sess('s2', '2026-01-02T00:00:00Z', '周报生成', [{ role: 'user', content: '无关' }]),
    ]
    const hits = matchSessions(sessions, 'weekly')
    expect(hits.map((h) => h.sessionId)).toEqual(['s1'])
    expect(matchSessions(sessions, '周报')).toEqual([
      { sessionId: 's2', sessionTitle: '周报生成', createdAt: '2026-01-02T00:00:00Z' },
    ])
  })

  it('标题不命中但消息命中时，不进会话结果', () => {
    const sessions = [sess('s1', '2026-01-01T00:00:00Z', '随便聊聊', [{ role: 'user', content: '周报怎么写' }])]
    expect(matchSessions(sessions, '周报')).toEqual([])
  })

  it('按创建时间倒序，空 query 返回 []', () => {
    const sessions = [
      sess('a', '2025-01-01T00:00:00Z', '项目甲组会', []),
      sess('b', '2025-02-01T00:00:00Z', '项目乙组会', []),
    ]
    expect(matchSessions(sessions, '组会').map((h) => h.sessionId)).toEqual(['b', 'a'])
    expect(matchSessions(sessions, '')).toEqual([])
    expect(matchSessions(sessions, '   ')).toEqual([])
  })
})
