/**
 * 跨会话全文搜索：纯函数实现，不依赖 store，便于单元测试与复用。
 * 只读消息 content 与会话标题，不触碰 images/orch 等重字段。
 */

/** 搜索所需的最小会话/消息结构（ChatMessage 的 role 是字面量联合，收窄为 string 便于测试构造） */
export interface SearchableSession {
  id: string
  title: string
  createdAt: string
  messages: { role: string; content: string }[]
}

/** 消息命中结果 */
export interface MessageHit {
  sessionId: string
  sessionTitle: string
  msgIndex: number
  role: string
  snippet: string
  createdAt: string
}

/** 会话标题命中结果 */
export interface SessionHit {
  sessionId: string
  sessionTitle: string
  createdAt: string
}

/** 性能护栏：最多扫描的消息总条数（会话按创建时间倒序，优先扫描新会话） */
export const SCAN_LIMIT = 2000
/** 命中词前后各保留的上下文字符数 */
export const CONTEXT = 40

/** 按会话创建时间倒序（ISO 字符串可直接比较） */
const byCreatedDesc = (a: { createdAt: string }, b: { createdAt: string }) =>
  a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0

/** 大小写不敏感查找首个命中下标，无命中返回 -1 */
function indexOfCI(haystack: string, needle: string): number {
  return haystack.toLowerCase().indexOf(needle.toLowerCase())
}

/**
 * 截取命中词上下文片段：命中词前后各 ~context 字，越界侧补省略号。
 * 片段内连续空白折叠为单空格，便于单行展示。未命中或空 query 返回 ''。
 */
export function makeSnippet(content: string, query: string, context = CONTEXT): string {
  const q = query.trim()
  if (!q) return ''
  const idx = indexOfCI(content, q)
  if (idx < 0) return ''
  const start = Math.max(0, idx - context)
  const end = Math.min(content.length, idx + q.length + context)
  const piece = content.slice(start, end).replace(/\s+/g, ' ').trim()
  return (start > 0 ? '…' : '') + piece + (end < content.length ? '…' : '')
}

/**
 * 跨所有会话检索消息全文。
 * - 大小写不敏感；每条消息最多返回一个命中（首个出现位置，附带上下文片段）
 * - 结果按会话创建时间倒序（同会话内按消息下标自然顺序）
 * - 空 query 返回 []
 * - 护栏：按会话创建时间倒序累计扫描，超过 limit 条消息即停止（牺牲最旧的会话）
 */
export function searchMessages(
  sessions: SearchableSession[],
  query: string,
  opts: { limit?: number; context?: number } = {},
): MessageHit[] {
  const q = query.trim()
  if (!q) return []
  const limit = opts.limit ?? SCAN_LIMIT
  const context = opts.context ?? CONTEXT
  const out: MessageHit[] = []
  let scanned = 0
  for (const s of [...sessions].sort(byCreatedDesc)) {
    if (scanned >= limit) break
    for (let i = 0; i < s.messages.length; i++) {
      if (scanned >= limit) break
      scanned++
      const m = s.messages[i]
      const content = typeof m?.content === 'string' ? m.content : ''
      if (!content || indexOfCI(content, q) < 0) continue
      out.push({
        sessionId: s.id,
        sessionTitle: s.title,
        msgIndex: i,
        role: m.role,
        snippet: makeSnippet(content, q, context),
        createdAt: s.createdAt,
      })
    }
  }
  return out
}

/** 会话标题匹配（大小写不敏感），按创建时间倒序。空 query 返回 []。 */
export function matchSessions(sessions: SearchableSession[], query: string): SessionHit[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const out: SessionHit[] = []
  for (const s of [...sessions].sort(byCreatedDesc)) {
    if (typeof s.title === 'string' && s.title.toLowerCase().includes(q)) {
      out.push({ sessionId: s.id, sessionTitle: s.title, createdAt: s.createdAt })
    }
  }
  return out
}
