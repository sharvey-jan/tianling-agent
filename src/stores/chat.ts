import { defineStore } from 'pinia'
import { reactive } from 'vue'
import { api, type Artifact, type ChatMessage, type PlanStep, type RouteDecision } from '../api/tianling'
import { useToastStore } from './toast'
import { useArtifactStore } from './artifacts'
import { kvGet, kvSet } from '../wasm/idb'

export interface ChatItem extends ChatMessage {
  streaming?: boolean
  route?: RouteDecision
  hits?: number
  failed?: boolean
  /** 深度模式的编排过程（执行图数据） */
  orch?: OrchState
  /** 引用展开后的上下文（仅用户消息使用，供后续历史携带） */
  quoteContext?: string
  /** 用户消息里 #qN 引用标记与消息下标的对应关系 */
  quoteRefs?: { token: string; index: number }[]
  /** 用户消息附带的图片（dataURL） */
  images?: string[]
}

export interface OrchStepState extends PlanStep {
  status: 'pending' | 'running' | 'revising' | 'done' | 'failed'
  output: string
}

export type ActivityKind =
  | 'thinking'
  | 'kb'
  | 'model'
  | 'tool'
  | 'skill'
  | 'mcp'
  | 'web'
  | 'file'
  | 'draft'
  | 'review'
  | 'artifact'
  | 'error'

/** 智能体活动流中的一项（思考、检索、模型调用、撰写、评审、成果…）。 */
export interface OrchActivity {
  id: string
  kind: ActivityKind
  title: string
  detail?: string
  meta?: string
  status: 'running' | 'done' | 'failed'
  output?: string
}

export interface OrchState {
  steps: OrchStepState[]
  /** 活动流：按发生顺序实时追加 */
  activities: OrchActivity[]
  /** 单行思考/状态文案，原地覆盖显示 */
  thinking?: string
  criticPass?: boolean
  criticFeedback?: string
  artifact?: Artifact
}

export interface Session {
  id: string
  title: string
  createdAt: string
  messages: ChatItem[]
}

const KEY = 'sessions'
let seq = 0
const newId = () => `s${Date.now().toString(36)}${(seq++).toString(36)}`

/** 当前深度编排的停止钩子（由 sendDeep 注册） */
let stopDeep: (() => void) | null = null
/** 当前普通对话的停止钩子（由 sendChat 注册） */
let stopChat: (() => void) | null = null

/** 新增或更新一条活动（同 id 视为同一条，支持流式覆盖）。 */
function upsertActivity(
  orch: OrchState,
  data: { id?: string; kind: ActivityKind; title: string; detail?: string; meta?: string; status?: OrchActivity['status']; output?: string },
): OrchActivity {
  const id = data.id || `${data.kind}-${orch.activities.length}`
  let act = orch.activities.find((a) => a.id === id)
  if (!act) {
    act = {
      id,
      kind: data.kind,
      title: data.title,
      detail: data.detail,
      meta: data.meta,
      status: data.status ?? 'running',
      output: data.output,
    }
    orch.activities.push(act)
  } else {
    act.title = data.title
    if (data.detail !== undefined) act.detail = data.detail
    if (data.meta !== undefined) act.meta = data.meta
    if (data.status) act.status = data.status
    if (data.output !== undefined) act.output = data.output
  }
  return act
}

/** 多会话对话状态：会话持久化在 IndexedDB，刷新不丢失。 */
export const useChatStore = defineStore('chat', {
  state: () => ({
    sessions: [] as Session[],
    activeId: '',
    sending: false,
    /** 深度模式是否正在编排（用于显示停止按钮） */
    deepRunning: false,
    /** 深度模式：走多智能体编排（Planner/Worker/Critic） */
    deepMode: false,
    /** 手动指定推理模型：route 为空表示自动智能路由 */
    modelRoute: '' as '' | 'local' | 'cloud',
    modelOverride: '' as string,
  }),
  getters: {
    active(state): Session | undefined {
      return state.sessions.find((s) => s.id === state.activeId)
    },
    messages(): ChatItem[] {
      return this.active?.messages ?? []
    },
    history(): ChatMessage[] {
      const list = this.messages.filter((m) => !m.streaming && !m.failed && m.content)
      return list.map(({ role, content, quoteContext, images }, i) => ({
        role,
        content: quoteContext || content,
        // 图片体积大：仅保留最近 2 条带图消息，避免多轮后 token 成本与存储暴涨
        ...(images?.length && i >= list.length - 2 ? { images } : {}),
      }))
    },
  },
  actions: {
    async load() {
      try {
        const raw = await kvGet(KEY)
        if (raw) {
          const data = JSON.parse(raw)
          this.sessions = Array.isArray(data.sessions) ? data.sessions : []
          this.activeId = data.activeId ?? ''
        }
      } catch {
        // 忽略损坏的历史数据
      }
      this.sessions = this.sessions.filter((s) => s && s.id && Array.isArray(s.messages))
      if (!this.sessions.length) this.createSession(false)
      if (!this.active) this.activeId = this.sessions[0].id
    },
    async persist() {
      try {
        await kvSet(KEY, JSON.stringify({ sessions: this.sessions, activeId: this.activeId }))
      } catch {
        // 存储失败不阻断使用（如配额不足）
      }
    },
    createSession(persist = true) {
      const s: Session = { id: newId(), title: '新会话', createdAt: new Date().toISOString(), messages: [] }
      this.sessions.unshift(s)
      this.activeId = s.id
      if (persist) this.persist()
    },
    switchSession(id: string) {
      if (!this.sending && id !== this.activeId) {
        this.activeId = id
        this.persist()
      }
    },
    renameSession(id: string, title: string) {
      const s = this.sessions.find((x) => x.id === id)
      const t = title.trim()
      if (!s || !t || s.title === t) return
      s.title = t
      this.persist()
    },
    removeSession(id: string) {
      this.sessions = this.sessions.filter((s) => s.id !== id)
      if (this.activeId === id) {
        this.activeId = this.sessions[0]?.id ?? ''
      }
      if (!this.sessions.length) this.createSession(false)
      this.persist()
    },
    clearActive() {
      const s = this.active
      if (s && !this.sending) {
        s.messages = []
        this.persist()
      }
    },
    send(text: string, context?: string, quoteRefs?: { token: string; index: number }[], images?: string[]) {
      return this.deepMode ? this.sendDeep(text, context, quoteRefs) : this.sendChat(text, context, quoteRefs, images)
    },
    /** 停止当前生成（普通对话或深度编排） */
    stop() {
      const hook = stopDeep
      if (hook) {
        stopDeep = null
        hook()
        return
      }
      const chatHook = stopChat
      if (chatHook) {
        stopChat = null
        chatHook()
      }
    },
    /** 普通对话：单轮流式生成 */
    async sendChat(text: string, context?: string, quoteRefs?: { token: string; index: number }[], images?: string[]) {
      const toast = useToastStore()
      const s = this.active
      const q = text.trim()
      if (!s || !q || this.sending) return
      if (s.title === '新会话') s.title = q.slice(0, 18)

      const ctx = context && context !== q ? context : undefined
      s.messages.push({ role: 'user', content: q, quoteContext: ctx, quoteRefs, images })
      // 必须是 reactive 对象：后续按 token 追加内容才能触发视图更新（打字机效果）
      const reply = reactive<ChatItem>({ role: 'assistant', content: '', streaming: true })
      s.messages.push(reply)
      this.sending = true
      let aborted = false
      stopChat = () => {
        aborted = true
        api.stop()
      }

      try {
        // 历史不含最后这条空的 assistant 占位
        const hist = this.history.slice(0, -1)
        const out = await api.chat(
          ctx || q,
          hist,
          (chunk) => {
            reply.content += chunk
          },
          { route: this.modelRoute || undefined, model: this.modelOverride || undefined, images },
        )
        if (out.result) {
          reply.content = out.result.answer || reply.content
          reply.route = out.result.route
          reply.hits = out.result.hits?.length ?? 0
        }
        if (out.error) {
          toast.error(out.error)
        }
      } catch (e) {
        if (aborted) {
          // 用户主动停止：保留已生成内容，不按失败处理
          toast.success('已停止生成')
        } else {
          reply.failed = true
          reply.content = reply.content || String((e as Error).message || e)
          toast.error((e as Error).message || String(e))
        }
      } finally {
        stopChat = null
        reply.streaming = false
        this.sending = false
        this.persist()
      }
    },
    /** 深度模式：多智能体编排（Planner → Worker×N → Critic），事件驱动执行图 */
    async sendDeep(text: string, context?: string, quoteRefs?: { token: string; index: number }[]) {
      const toast = useToastStore()
      const artifacts = useArtifactStore()
      const s = this.active
      const q = text.trim()
      if (!s || !q || this.sending) return
      if (s.title === '新会话') s.title = q.slice(0, 18)

      const ctx = context && context !== q ? context : undefined
      s.messages.push({ role: 'user', content: q, quoteContext: ctx, quoteRefs })
      // reactive：编排事件里的步骤/活动增量才能实时驱动视图更新
      const reply = reactive<ChatItem>({
        role: 'assistant',
        content: '',
        streaming: true,
        orch: { steps: [], activities: [], thinking: '' },
      })
      s.messages.push(reply)
      this.sending = true
      this.deepRunning = true

      const orch = reply.orch!
      let cancelled = false
      const hook = () => {
        cancelled = true
        api.stop()
        for (const a of orch.activities) {
          if (a.status === 'running') {
            a.status = 'done'
            a.meta = a.meta || '已停止'
          }
        }
        orch.thinking = '已停止'
        reply.content = reply.content || '已停止组织。'
        reply.streaming = false
        this.sending = false
        this.deepRunning = false
        this.persist()
      }
      stopDeep = hook

      try {
        // 携带会话历史（不含当前轮），编排的 Planner/Worker/Critic 共享上下文
        const hist = this.history.slice(0, -1)
        const result = await api.orchestrate(ctx || q, hist, (ev) => {
          if (cancelled) return
          switch (ev.type) {
            case 'plan': {
              orch.steps = (ev.payload.steps as PlanStep[]).map((st) => ({
                ...st,
                status: 'pending' as const,
                output: '',
              }))
              break
            }
            case 'step_start': {
              const idx = ev.payload.index
              const st = orch.steps[idx]
              if (st) {
                st.status = ev.payload.revise ? 'revising' : 'running'
                st.output = ''
              }
              const title = ev.payload.revise ? `修订：${st?.title ?? '成果'}` : `撰写：${st?.title ?? ''}`
              upsertActivity(orch, { id: `draft-${idx}`, kind: 'draft', title, status: 'running', output: '' })
              break
            }
            case 'step_delta': {
              const st = orch.steps[ev.payload.index]
              if (st) st.output += ev.payload.delta
              const act = orch.activities.find((a) => a.id === `draft-${ev.payload.index}`)
              if (act) act.output = (act.output ?? '') + ev.payload.delta
              break
            }
            case 'step_done': {
              const st = orch.steps[ev.payload.index]
              if (st) {
                st.status = 'done'
                if (ev.payload.output) st.output = ev.payload.output
              }
              const act = orch.activities.find((a) => a.id === `draft-${ev.payload.index}`)
              if (act) {
                act.status = 'done'
                if (ev.payload.output) act.output = ev.payload.output
              }
              break
            }
            case 'activity': {
              const p = ev.payload
              if (p.kind === 'thinking') {
                orch.thinking = p.detail || p.title || ''
              } else {
                upsertActivity(orch, {
                  id: p.id,
                  kind: p.kind,
                  title: p.title,
                  detail: p.detail,
                  meta: p.meta,
                  status: p.status,
                  output: p.output,
                })
              }
              break
            }
            case 'critic': {
              orch.criticPass = !!ev.payload.pass
              orch.criticFeedback = ev.payload.feedback || ''
              break
            }
            case 'error': {
              const idx = ev.payload.index
              if (typeof idx === 'number' && orch.steps[idx]) orch.steps[idx].status = 'failed'
              for (const a of orch.activities) {
                if (a.status === 'running') a.status = 'failed'
              }
              upsertActivity(orch, {
                id: 'error',
                kind: 'error',
                title: '执行出错',
                detail: ev.payload.message,
                status: 'failed',
              })
              toast.error(ev.payload.message)
              break
            }
          }
        })
        if (cancelled) return
        reply.content = result.answer
        if (orch) orch.artifact = result.artifact
        // 成果静默入工作记录列表，点击卡片打开
        if (result.artifact?.content) {
          artifacts.upsert(result.artifact.title, result.artifact.content)
        }
      } catch (e) {
        if (cancelled) return
        const running = orch.steps.find((st) => st.status === 'running' || st.status === 'revising')
        if (running) running.status = 'failed'
        for (const a of orch.activities) {
          if (a.status === 'running') a.status = 'failed'
        }
        reply.failed = true
        reply.content = reply.content || String((e as Error).message || e)
        toast.error((e as Error).message || String(e))
      } finally {
        if (stopDeep === hook) stopDeep = null
        if (!cancelled) {
          reply.streaming = false
          this.sending = false
          this.deepRunning = false
          this.persist()
        }
      }
    },
  },
})
