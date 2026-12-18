/**
 * 对话状态机：多会话管理 + 普通流式对话（sendChat）+ 深度编排（sendDeep）三块能力。
 * 安全阀：streamWatchdog 每 5 秒检查，超过 120 秒无数据自动止损；编排暂停时跳过检查。
 * 暂停/继续/重跑通过模块级钩子（stopDeep / runningOrch）与 api.orchPause/Resume 协作。
 * 持久化键：'sessions'（IndexedDB），保存会话列表与 activeId；reviewPlan 开关存 localStorage。
 */
import { defineStore } from 'pinia'
import { reactive } from 'vue'
import { api, type Artifact, type ChatMessage, type PlanStep, type RagHit, type RouteDecision, type Usage } from '../api/tianling'
import { useToastStore } from './toast'
import { useArtifactStore } from './artifacts'
import { usePlanReviewStore } from './planReview'
import { useSkillPackStore } from './skillpacks'
import { useMemoryStore, parseMemoryExtract } from './memory'
import { useHostStore } from './host'
import { friendlyError } from '../utils/errors'
import { fmtTokens } from '../utils/format'
import { kvGet, kvSet } from '../wasm/idb'

export interface ChatItem extends ChatMessage {
  streaming?: boolean
  route?: RouteDecision
  /** 命中的知识库片段（含原文，供溯源引用展示）。旧持久化数据此字段为 number，渲染时需类型守卫 */
  hits?: RagHit[]
  failed?: boolean
  /** 深度模式的编排过程（执行图数据） */
  orch?: OrchState
  /** 引用展开后的上下文（仅用户消息使用，供后续历史携带） */
  quoteContext?: string
  /** 用户消息里 #qN 引用标记与消息下标的对应关系 */
  quoteRefs?: { token: string; index: number }[]
  /** 用户消息附带的图片（dataURL） */
  images?: string[]
  /** 编排在沙箱中生成的文件路径 */
  files?: string[]
  /** 本次回复消耗的 token 用量（编排消息为整次编排的汇总；旧数据无此字段） */
  usage?: Usage
  /** 本轮回复前自动压缩过上下文（展示「已压缩上下文」徽章） */
  compacted?: { before: number; after: number }
  /** assistant 消息的发送时间戳（epoch ms）；旧持久化数据无此字段，按日统计时回退会话 createdAt */
  ts?: number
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
  | 'shell'
  | 'pc'
  | 'draft'
  | 'review'
  | 'artifact'
  | 'context'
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
  /** 计划目标（plan 事件里的 goal，供展示/回溯） */
  goal?: string
  steps: OrchStepState[]
  /** 活动流：按发生顺序实时追加 */
  activities: OrchActivity[]
  /** 单行思考/状态文案，原地覆盖显示 */
  thinking?: string
  criticPass?: boolean
  criticFeedback?: string
  artifact?: Artifact
  /** 编排是否处于暂停态（点击暂停后置位、EvPaused 事件确认、继续/停止/结束时清除） */
  paused?: boolean
}

export interface Session {
  id: string
  title: string
  createdAt: string
  messages: ChatItem[]
  /** 会话工作目录（桌面端）：本机命令与文件工具的默认目录 */
  workDir?: string
  /** 上下文压缩记录：前 folded 条历史消息已压成 summary，后续轮次只携带摘要与压缩点之后的消息 */
  compaction?: { folded: number; summary: string }
}

const KEY = 'sessions'
let seq = 0
const newId = () => `s${Date.now().toString(36)}${(seq++).toString(36)}`

/** 当前深度编排的停止钩子（由 sendDeep / rerunStep 注册） */
let stopDeep: (() => void) | null = null
/** 当前深度编排的执行图引用（暂停/继续按钮据此更新 UI 与清除暂停态） */
let runningOrch: OrchState | null = null
/** 当前普通对话的停止钩子（由 sendChat 注册） */
let stopChat: (() => void) | null = null

const STREAM_IDLE_MS = 120000
/**
 * 流式看门狗：每 5 秒检查一次，超过 120 秒没有新数据（服务端悬挂/限流导致流卡死）时触发 onFire。
 * lastAt 返回最近一次收到数据的时间戳；suspended 为真时（如编排暂停）跳过检查。
 */
function streamWatchdog(lastAt: () => number, onFire: () => void, suspended?: () => boolean) {
  const timer = setInterval(() => {
    if (suspended?.()) return
    if (Date.now() - lastAt() > STREAM_IDLE_MS) {
      onFire()
      clearInterval(timer)
    }
  }, 5000)
  return { stop: () => clearInterval(timer) }
}

/** 记忆提取是否正在进行：防止 fire-and-forget 的提取调用重入叠加 */
let extracting = false

/** 截取文本节选，避免提取 prompt 过长 */
const excerpt = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s)

/**
 * 任务信号词兜底：意图判定模型不守输出格式时（弱模型常见），按请求文本中的
 * 任务/交付物关键词判断——命中按编排处理，否则直接回答。
 */
function taskLike(text: string): boolean {
  return /报告|表格|报表|PPT|演示|幻灯|周报|月报|日报|纪要|邮件|方案|调研|对比|批量|生成|制作|整理|汇总|合并|导出|多步|附件|流程|【附件/.test(text)
}

/** 新增或更新一条活动（同 id 视为同一条，支持流式覆盖）。 */function upsertActivity(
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
    /** 失败步骤单独重跑是否进行中（重跑按钮互斥禁用） */
    rerunRunning: false,
    /** 深度模式：走多智能体编排（Planner/Worker/Critic） */
    deepMode: false,
    /** 工作模式：规划完成后是否等待用户确认/修改计划 */
    reviewPlan: localStorage.getItem('tl:reviewPlan') !== '0',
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
      const mapped = list.map(({ role, content, quoteContext, images }, i) => ({
        role,
        content: quoteContext || content,
        // 图片体积大：仅保留最近 2 条带图消息，避免多轮后 token 成本与存储暴涨
        ...(images?.length && i >= list.length - 2 ? { images } : {}),
      }))
      // 已压缩过：只带摘要与压缩点之后的消息，界面里的完整历史不受影响
      const c = this.active?.compaction
      if (!c || c.folded <= 0) return mapped
      return [{ role: 'user', content: c.summary }, ...mapped.slice(Math.min(c.folded, mapped.length))]
    },
    /** 当前深度编排是否已请求暂停（用于顶栏「暂停/继续」按钮切换） */
    deepPaused(): boolean {
      return runningOrch?.paused === true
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
        // 消息清空后压缩记录随之失效
        s.compaction = undefined
        this.persist()
      }
    },
    /** 指定当前会话的工作目录（传空串清除）：本机命令与文件工具默认在此目录内操作 */
    setWorkDir(dir: string) {
      const s = this.active
      if (!s) return
      const d = dir.trim()
      if (s.workDir === d) return
      s.workDir = d || undefined
      this.persist()
    },
    send(text: string, context?: string, quoteRefs?: { token: string; index: number }[], images?: string[]) {
      return this.deepMode ? this.sendSmart(text, context, quoteRefs, images) : this.sendChat(text, context, quoteRefs, images)
    },
    /**
     * 工作模式智能分流：不是所有提问都需要流程编排。
     * 先做一次轻量意图判定——闲聊、问答、解释类直接流式回答（体验与普通对话
     * 一致）；只有真正需要多步骤执行/交付成果的任务才进编排。判定失败或文本
     * 超长（大概率携带附件/复杂上下文）时按编排处理，不损失既有能力。
     */
    async sendSmart(text: string, context?: string, quoteRefs?: { token: string; index: number }[], images?: string[]) {
      const q = text.trim()
      this.sending = true
      let orchestrate = true
      try {
        if (this.modelRoute === 'local') {
          // 显式本地模型：小模型做意图判定既慢又不可靠，直接用关键词规则
          orchestrate = taskLike(context || q)
        } else if ((context || q).length <= 2000) {
          orchestrate = await this.judgeOrchestration(context || q)
        }
      } catch {
        orchestrate = true
      }
      this.sending = false
      if (orchestrate) return this.sendDeep(text, context, quoteRefs)
      return this.sendChat(text, context, quoteRefs, images)
    },
    /** 轻量意图判定：只回 DIRECT / ORCHESTRATE 两个词，单次极小请求。 */
    async judgeOrchestration(text: string): Promise<boolean> {
      const prompt = [
        '判断用户请求是否需要拆解成多个步骤执行后再交付（如调研并写报告、生成长文档/表格/演示文稿、批量处理、需要多个环节协作的任务）。',
        '- 闲聊、常识问答、概念解释、翻译、一句话点评、简单改写润色等 → 输出 DIRECT',
        '- 需要多步骤执行或产出交付物的任务 → 输出 ORCHESTRATE',
        '只输出 DIRECT 或 ORCHESTRATE 两个词之一，不要输出任何解释。',
        '',
        '【用户请求】' + excerpt(text, 500),
      ].join('\n')
      const out = await api.chat(prompt, [], () => {}, {
        route: this.modelRoute || undefined,
        model: this.modelOverride || undefined,
        noTools: true,
        workDir: this.active?.workDir,
      })
      const ans = out.result?.answer ?? ''
      const saysOrch = /ORCHESTRATE/i.test(ans)
      const saysDirect = /DIRECT/i.test(ans)
      // 弱模型可能把提示词里的两个选项一起复读出来——两词都出现或都没出现时，
      // 用请求文本的关键词兜底，避免误判。
      if (saysOrch !== saysDirect) return saysOrch
      return taskLike(text)
    },
    /** 设置工作模式是否在执行前确认计划（持久化到本地） */
    setReviewPlan(v: boolean) {
      this.reviewPlan = v
      try {
        localStorage.setItem('tl:reviewPlan', v ? '1' : '0')
      } catch {
        // 本地存储不可用时仅生效于当前会话
      }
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
      // ts 记录发送时刻，供用量统计按日归桶
      const reply = reactive<ChatItem>({ role: 'assistant', content: '', streaming: true, ts: Date.now() })
      s.messages.push(reply)
      this.sending = true
      let aborted = false
      let timedOut = false
      let lastActive = Date.now()
      stopChat = () => {
        aborted = true
        api.stop()
      }
      // 服务端悬挂/限流导致流卡死时自动止损（onDelta 会刷新 lastActive）
      const watchdog = streamWatchdog(
        () => lastActive,
        () => {
          aborted = true
          timedOut = true
          api.stop()
          toast.error('超过 120 秒没有收到新数据，已自动停止；可重试发送')
        },
      )

      try {
        // 历史不含最后这条空的 assistant 占位
        const hist = this.history.slice(0, -1)
        // 技能市场启用的技能包注入内核提示词（启停即时生效）
        const packsStore = useSkillPackStore()
        await packsStore.load()
        // 长期记忆注入内核提示词（开关关闭时不注入；历史消息里的内容不重复注入）
        const memoryStore = useMemoryStore()
        await memoryStore.load()
        const memories = memoryStore.enabled ? memoryStore.contents : []
        const out = await api.chat(
          ctx || q,
          hist,
          (chunk) => {
            reply.content += chunk
            lastActive = Date.now()
          },
          {
            route: this.modelRoute || undefined,
            model: this.modelOverride || undefined,
            images,
            packs: packsStore.enabledPacks,
            memories,
            workDir: s.workDir,
          },
        )
        if (out.result) {
          reply.content = out.result.answer || reply.content
          reply.route = out.result.route
          reply.hits = out.result.hits?.length ? out.result.hits : undefined
          if (out.result.usage) reply.usage = out.result.usage
          const c = out.result.compacted
          if (c) {
            reply.compacted = { before: c.before, after: c.after }
            // 记住摘要：后续轮次只携带摘要与压缩点之后的消息，避免每轮重复压缩。
            // 已有记录时，内核折叠的首条是上一次的摘要消息本身（不占消息列表下标）。
            if (c.folded > 0) {
              const prev = s.compaction?.folded ?? 0
              s.compaction = { folded: prev + c.folded - (prev > 0 ? 1 : 0), summary: c.summary }
            }
            toast.info(`上下文过长，已自动压缩（${fmtTokens(c.before)} → ${fmtTokens(c.after)} tokens）`)
          }
        }
        if (out.error) {
          // 主动停止产生的 error 不当作失败提示（看门狗超时已单独提示过）
          if (aborted) {
            if (!timedOut) toast.success('已停止生成')
          } else {
            toast.error(friendlyError(out.error))
          }
        }
      } catch (e) {
        if (aborted && !timedOut) {
          // 用户主动停止：保留已生成内容，不按失败处理（看门狗超时已提示过，不再重复）
          toast.success('已停止生成')
        } else if (!aborted) {
          reply.failed = true
          reply.content = reply.content || friendlyError(e)
          toast.error(friendlyError(e))
        }
      } finally {
        watchdog.stop()
        stopChat = null
        reply.streaming = false
        this.sending = false
        this.persist()
      }
      // 长期记忆自动提取：回复完整结束后静默进行（fire-and-forget，不阻塞、失败无感知）
      if (!aborted && !reply.failed && reply.content.trim()) {
        void this.extractMemory(ctx || q, reply.content)
      }
    },
    /** 静默提取长期记忆：把刚结束这轮对话交给模型判断是否值得记住。绝不影响主对话。 */
    async extractMemory(userText: string, replyText: string) {
      if (extracting) return
      extracting = true
      try {
        const memoryStore = useMemoryStore()
        await memoryStore.load()
        if (!memoryStore.enabled) return
        const prompt = [
          '判断下面这轮对话是否包含值得跨会话记住的用户信息（用户的事实、偏好、项目背景等，与助手无关的泛泛内容不要记）。',
          '若有，输出 JSON 数组，每项一句中文陈述（以「用户」开头）；若没有，输出 []。只输出 JSON，不要多余文字。',
          '',
          '【用户消息】' + excerpt(userText, 600),
          '【助手回复】' + excerpt(replyText, 1200),
        ].join('\n')
        // 绕过 chat store 直接裸调 api.chat：不占用 sending 状态，可与会话并行；不带 images/packs，避免打断或叠加成本
        const out = await api.chat(prompt, [], () => {}, { noTools: true, workDir: this.active?.workDir })
        const items = parseMemoryExtract(out.result?.answer ?? '')
        // 逐条去重（完全相同文本跳过）后入库
        for (const item of items) memoryStore.add(item, 'auto')
      } catch {
        // 提取失败完全静默：不 toast、不上报，主对话体验不受任何影响
      } finally {
        extracting = false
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
        ts: Date.now(),
        orch: { steps: [], activities: [], thinking: '' },
      })
      s.messages.push(reply)
      this.sending = true
      this.deepRunning = true
      // 新一轮编排：清空「本次运行始终允许」的本机能力授权
      void useHostStore().resetSession()

      const orch = reply.orch!
      runningOrch = orch
      let cancelled = false
      let lastActive = Date.now()
      let pausedLocal = false
      // 编排全程看门狗：模型流悬挂/限流时自动停止（暂停态跳过检查；每个事件刷新 lastActive）
      const watchdog = streamWatchdog(
        () => lastActive,
        () => {
          if (!cancelled) {
            toast.error('超过 120 秒没有收到新数据，编排已自动停止')
            hook()
          }
        },
        () => pausedLocal,
      )
      const hook = () => {
        cancelled = true
        api.stop()
        // 停止同时解除暂停态：Go 侧停止信号会让暂停等待退出（pauseGate 轮询 Stopped）
        orch.paused = false
        // 若正停在计划确认环节，一并关闭弹窗让 Go 继续走到取消分支
        usePlanReviewStore().cancel()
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
        // 技能市场启用的技能包注入 Planner/Worker 提示词（启停即时生效）
        const packsStore = useSkillPackStore()
        await packsStore.load()
        // 长期记忆注入 Worker 提示词：深度模式不做自动提取，但记忆库内容（含手动添加）同样生效
        const memoryStore = useMemoryStore()
        await memoryStore.load()
        const memories = memoryStore.enabled ? memoryStore.contents : []
        const result = await api.orchestrate(ctx || q, hist, (ev) => {
          if (cancelled) return
          lastActive = Date.now()
          pausedLocal = !!orch.paused
          switch (ev.type) {
            case 'plan': {
              if (typeof ev.payload.goal === 'string') orch.goal = ev.payload.goal
              orch.steps = (ev.payload.steps as PlanStep[]).map((st) => ({
                ...st,
                deps: st.deps?.length ? st.deps : undefined,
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
            case 'paused': {
              // 到达安全暂停点：顶栏按钮已切「继续」，这里同步执行图状态与提示文案
              orch.paused = true
              orch.thinking = ev.payload.message || '编排已暂停'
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
              toast.error(friendlyError(ev.payload.message))
              break
            }
          }
        }, { reviewPlan: this.reviewPlan, packs: packsStore.enabledPacks, memories, workDir: s.workDir })
        if (cancelled) return
        reply.content = result.answer
        if (orch) orch.artifact = result.artifact
        if (result.files?.length) reply.files = result.files
        if (result.usage) reply.usage = result.usage
        // 成果静默入工作记录列表，点击卡片打开
        if (result.artifact?.content) {
          artifacts.upsert(result.artifact.title, result.artifact.content)
        }
      } catch (e) {
        if (cancelled) return
        const msg = (e as Error).message || String(e)
        // 用户在计划确认环节取消：按正常结束处理，不算失败
        if (msg.includes('取消执行计划')) {
          orch.thinking = '已取消执行计划'
          for (const a of orch.activities) {
            if (a.status === 'running') a.status = 'done'
          }
          reply.content = '已取消执行计划。'
          return
        }
        const running = orch.steps.find((st) => st.status === 'running' || st.status === 'revising')
        if (running) running.status = 'failed'
        for (const a of orch.activities) {
          if (a.status === 'running') a.status = 'failed'
        }
        reply.failed = true
        reply.content = reply.content || friendlyError(msg)
        toast.error(friendlyError(msg))
      } finally {
        watchdog.stop()
        if (stopDeep === hook) stopDeep = null
        if (runningOrch === orch) runningOrch = null
        orch.paused = false
        if (!cancelled) {
          reply.streaming = false
          this.sending = false
          this.deepRunning = false
          this.persist()
        }
      }
    },
    /** 深度编排：请求暂停（执行流在下一个安全暂停点挂起；同步发信号不阻塞） */
    pauseDeep() {
      if (!this.deepRunning || this.deepPaused) return
      try {
        api.orchPause()
      } catch {
        // 内核未就绪时忽略（按钮仅在编排运行中出现）
        return
      }
      if (runningOrch) {
        runningOrch.paused = true
        runningOrch.thinking = '已请求暂停，将在当前步骤的安全边界挂起…'
      }
    },
    /** 深度编排：解除暂停，从挂起点继续执行 */
    resumeDeep() {
      if (!this.deepRunning || !this.deepPaused) return
      try {
        api.orchResume()
      } catch {
        // 内核未就绪时忽略
        return
      }
      if (runningOrch) {
        runningOrch.paused = false
        runningOrch.thinking = '已继续，正在恢复执行…'
      }
    },
    /** 深度编排：单独重跑某个失败步骤（复用原计划与前置产出，事件原位并入该消息执行图） */
    async rerunStep(replyItem: ChatItem, stepIndex: number) {
      const toast = useToastStore()
      const s = this.active
      const orch = replyItem?.orch
      if (!s || !orch || this.sending || this.deepRunning || this.rerunRunning) return
      const step = orch.steps[stepIndex]
      if (!step || step.status === 'running' || step.status === 'revising') return

      // 前置步骤（deps）未完成时不允许重跑：重跑会缺少必要上下文
      const blocked = (step.deps || []).find((d) => orch.steps[d]?.status !== 'done')
      if (blocked !== undefined) {
        toast.info(`前置步骤 ${blocked + 1} 尚未完成，暂无法重跑`)
        return
      }

      // 原计划（保持下标对齐）与各步骤产出（Go 侧按 deps 过滤后注入 Worker 上下文）
      const plan: PlanStep[] = orch.steps.map(({ title, detail, deps }) => ({ title, detail, deps }))
      const outputs = orch.steps.map((st) => st.output)
      // 原任务文本：取该回复前一条用户消息；取不到时退化为步骤标题与详情
      const pos = s.messages.indexOf(replyItem)
      const prev = pos > 0 ? s.messages[pos - 1] : undefined
      const task = (prev && prev.role === 'user' ? prev.content : '') || `${step.title}：${step.detail}`

      step.status = 'running'
      step.output = ''
      replyItem.streaming = true
      this.sending = true
      this.rerunRunning = true
      let cancelled = false
      let errTold = false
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
        replyItem.streaming = false
        this.sending = false
        this.rerunRunning = false
      }
      stopDeep = hook

      try {
        const hist = this.history.slice(0, -1)
        const packsStore = useSkillPackStore()
        await packsStore.load()
        const memoryStore = useMemoryStore()
        await memoryStore.load()
        const memories = memoryStore.enabled ? memoryStore.contents : []
        const result = await api.orchestrate(task, hist, (ev) => {
          if (cancelled) return
          switch (ev.type) {
            case 'step_start': {
              const st = orch.steps[ev.payload.index]
              if (st) {
                st.status = 'running'
                st.output = ''
              }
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
            case 'error': {
              errTold = true
              const idx = ev.payload.index
              if (typeof idx === 'number' && orch.steps[idx]) orch.steps[idx].status = 'failed'
              for (const a of orch.activities) {
                if (a.status === 'running') a.status = 'failed'
              }
              upsertActivity(orch, { id: 'error', kind: 'error', title: '执行出错', detail: ev.payload.message, status: 'failed' })
              toast.error(friendlyError(ev.payload.message))
              break
            }
          }
        }, { packs: packsStore.enabledPacks, memories, workDir: s.workDir, rerun: { plan, stepIndex, task, outputs } })
        if (cancelled) return
        const st = orch.steps[stepIndex]
        if (st) {
          st.status = 'done'
          if (result.answer) st.output = result.answer
        }
        // 重跑写入的文件合并进消息（按路径去重）
        if (result.files?.length) {
          const merged = replyItem.files ?? []
          for (const f of result.files) {
            if (!merged.includes(f)) merged.push(f)
          }
          replyItem.files = merged
        }
        // 重跑消耗的 token 用量累加进消息用量
        if (result.usage) {
          replyItem.usage = replyItem.usage
            ? {
                prompt_tokens: (replyItem.usage.prompt_tokens || 0) + (result.usage.prompt_tokens || 0),
                completion_tokens: (replyItem.usage.completion_tokens || 0) + (result.usage.completion_tokens || 0),
              }
            : result.usage
        }
        orch.thinking = '步骤已重跑'
        toast.success('步骤已重跑')
      } catch (e) {
        if (cancelled) return
        const st = orch.steps[stepIndex]
        if (st) st.status = 'failed'
        for (const a of orch.activities) {
          if (a.status === 'running') a.status = 'failed'
        }
        // error 事件已 toast 过则不重复提示
        if (!errTold) toast.error(friendlyError(e))
      } finally {
        if (stopDeep === hook) stopDeep = null
        replyItem.streaming = false
        this.sending = false
        this.rerunRunning = false
        this.persist()
      }
    },
  },
})
