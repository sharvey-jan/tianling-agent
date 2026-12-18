/** 天灵 WASM 内核的类型化 API 封装。 */
import { indexClient } from '../wasm/indexClient'

export interface LLMConfig {
  localBaseUrl: string
  localModel: string
  cloudProvider: string
  cloudBaseUrl: string
  cloudModel: string
  cloudApiKey: string
  embedModel: string
  routeMode: 'auto' | 'local' | 'cloud'
  searchProvider: 'deepseek' | 'bing'
  searchBaseUrl: string
  searchApiKey: string
  mcpServers: string
  temperature: number
}

export interface RouteDecision {
  provider: string
  model: string
  reason: string
}

export interface RagHit {
  chunk: { id: string; docId: string; seq: number; text: string }
  score: number
  doc: string
}

export interface KbDoc {
  id: string
  name: string
  chunks: number
  chars: number
  createdAt: string
  embedded: boolean
}

export interface KbStats {
  docs: number
  chunks: number
  embedded: boolean
  embedName: string
}

/** 工具/技能元信息 */
export interface ToolInfo {
  name: string
  kind: 'tool' | 'skill' | 'mcp' | 'web' | 'kb' | 'file' | 'shell' | 'pc'
  display: string
  description: string
}

/** 沙箱文件历史快照摘要 */
export interface SandboxVersion {
  /** 快照位置，0 表示最近一次覆盖前的内容 */
  index: number
  /** 内容字节数 */
  size: number
  /** 前 80 字预览 */
  preview: string
}

/** 沙箱文件树的单个条目（Go 内核返回，相对列出目录的路径） */
export interface SandboxEntry {
  /** 相对列出目录的相对路径（如 "docs/a.md"） */
  path: string
  /** 是否目录 */
  isDir?: boolean
  /** 文件内容字节数（目录无） */
  size?: number
  /** 最近更新时间（RFC3339，可能为空） */
  updatedAt?: string
}

/** Token 用量统计（Go 内核 Usage 透传；流式拿不到真实 usage 时为估算值） */
export interface Usage {
  /** 输入 token 数 */
  prompt_tokens: number
  /** 输出 token 数 */
  completion_tokens: number
  /** 为 true 表示按字符数估算而非模型返回的真实用量 */
  estimated?: boolean
}

export interface ChatOutcome {
  result: ChatResult
  error?: string
}

/** 上下文自动压缩记录（内核 Compaction）：较早的消息被模型压成一段摘要 */
export interface Compaction {
  /** 压缩前 / 压缩后的估算 token */
  before: number
  after: number
  /** 被摘要替换的历史消息条数；工具循环内的压缩为 0 */
  folded: number
  /** 摘要消息正文（已带「历史对话摘要」前缀，可直接作为一条消息回传） */
  summary: string
}

export interface ChatResult {
  answer: string
  route: RouteDecision
  hits: RagHit[]
  /** 本次对话的 token 用量 */
  usage?: Usage
  /** 本轮发生上下文自动压缩时存在 */
  compacted?: Compaction
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  /** base64 dataURL 图片（多模态输入） */
  images?: string[]
}

/** 技能市场启用的技能包引用（随 chat/orchestrate 注入内核提示词） */
export interface SkillPackRef {
  name: string
  description: string
  prompt: string
}

// ---- 多智能体编排（M3） ----

export interface PlanStep {
  title: string
  detail: string
  /** 依赖的前置步骤下标（0-based）；为空表示无依赖 */
  deps?: number[]
}

export interface Artifact {
  title: string
  content: string
}

export interface OrchResult {
  answer: string
  artifact: Artifact
  steps: PlanStep[]
  /** 本次在沙箱中生成的产物路径 */
  files?: string[]
  /** 整次编排累计 token 用量（Planner/Worker/Critic 全部调用之和） */
  usage?: Usage
}

export type OrchEventType =
  | 'plan'
  | 'step_start'
  | 'step_delta'
  | 'step_done'
  | 'critic'
  | 'activity'
  | 'paused'
  | 'done'
  | 'error'

/** paused 事件载荷：暂停点处的步骤状态摘要（Go pausedInfo） */
export interface OrchPausedInfo {
  /** 暂停位置相关的步骤下标（评审前为 -1） */
  stepIndex: number
  stepTitle: string
  /** 已完成步骤数 / 计划总步骤数 */
  completed: number
  total: number
  /** 面向用户的暂停说明 */
  message: string
}

/** 失败步骤单独重跑参数：跳过 Planner/Critic，只执行计划中的某一步 */
export interface OrchRerunSpec {
  /** 完整计划（含全部步骤，保持原下标） */
  plan: PlanStep[]
  /** 要重跑的步骤下标 */
  stepIndex: number
  /** 原始任务文本（作为 Worker 的任务目标） */
  task: string
  /** 前置步骤的已有产出，注入 Worker 上下文（可选） */
  outputs?: string[]
}

export interface OrchEvent {
  type: OrchEventType
  payload: any
}

function kernel(): Window['tianling'] {
  if (!window.tianling) {
    throw new Error('智能体内核尚未就绪')
  }
  return window.tianling
}

export const api = {
  getConfig: (): LLMConfig => JSON.parse(kernel().getConfig()),
  setConfig: (cfg: LLMConfig) => kernel().setConfig(JSON.stringify(cfg)),
  chat: (
    text: string,
    history: ChatMessage[],
    onDelta: (s: string) => void,
    opts?: {
      route?: string
      model?: string
      images?: string[]
      packs?: SkillPackRef[]
      memories?: string[]
      /** 专用代理模式：'plugin' 为插件开发助手 */
      mode?: 'plugin'
      /** 内部调用（意图判定/记忆提取）：不注入工具定义与工具循环 */
      noTools?: boolean
      /** 当前会话工作目录：本机工具的默认目录 */
      workDir?: string
    },
  ): Promise<ChatOutcome> =>
    kernel()
      .chat(
        JSON.stringify({
          text,
          history,
          route: opts?.route || '',
          model: opts?.model || '',
          images: opts?.images || [],
          packs: opts?.packs || [],
          memories: opts?.memories || [],
          mode: opts?.mode || '',
          noTools: !!opts?.noTools,
          workDir: opts?.workDir || '',
        }),
        onDelta,
      )
      .then((r) => {
        const obj = JSON.parse(r)
        return obj.error ? (obj as ChatOutcome) : { result: obj as ChatResult }
      }),
  orchestrate: (
    task: string,
    history: ChatMessage[],
    onEvent: (ev: OrchEvent) => void,
    opts?: { reviewPlan?: boolean; packs?: SkillPackRef[]; memories?: string[]; rerun?: OrchRerunSpec; workDir?: string },
  ): Promise<OrchResult> =>
    kernel()
      .orchestrate(
        JSON.stringify({
          task,
          history,
          reviewPlan: !!opts?.reviewPlan && !opts?.rerun,
          packs: opts?.packs || [],
          memories: opts?.memories || [],
          workDir: opts?.workDir || '',
          ...(opts?.rerun ? { rerun: { ...opts.rerun, plan: { goal: opts.rerun.task, steps: opts.rerun.plan } } } : {}),
        }),
        (evType: string, payload: string) => onEvent({ type: evType as OrchEventType, payload: JSON.parse(payload) }),
      )
      .then((r) => JSON.parse(r)),
  ingestDoc: (name: string, data: Uint8Array): Promise<KbDoc> =>
    indexClient.ingestDoc(name, data).then((r) => JSON.parse(r)),
  ingestText: (name: string, text: string): Promise<KbDoc> =>
    indexClient.ingestText(name, text).then((r) => JSON.parse(r)),
  /** 只解析文档文本（不写入知识库），供对话附件使用；解析在索引 Worker 中执行 */
  extractDoc: (name: string, data: Uint8Array): Promise<{ text: string; chars: number }> =>
    indexClient.extractDoc(name, data).then((r) => JSON.parse(r)),
  ragSearch: (query: string, topK = 5): Promise<RagHit[]> =>
    kernel().ragSearch(query, topK).then((r) => JSON.parse(r)),
  ragList: (): KbDoc[] => JSON.parse(kernel().ragList()),
  ragDelete: (id: string): Promise<boolean> => indexClient.deleteDoc(id),
  ragStats: (): KbStats => JSON.parse(kernel().ragStats()),
  reembed: (onProgress: (done: number, total: number) => void): Promise<number> =>
    indexClient.reembed(onProgress),
  /** 智能体可用工具/技能元信息 */
  tools: (): ToolInfo[] => JSON.parse(kernel().tools()),
  /** 读取沙箱文件内容（查看/下载智能体产物；异步防 WASM 死锁） */
  sandboxRead: (path: string): Promise<{ path: string; content?: string; error?: string }> =>
    kernel().sandboxRead(path).then((r) => JSON.parse(r)),
  /** 写入沙箱文件（覆盖旧内容前自动生成历史快照） */
  sandboxWrite: (path: string, content: string): Promise<{ ok: boolean; error?: string }> =>
    kernel().sandboxWrite(path, content).then((r) => JSON.parse(r)),
  /** 以 path 为根列出全沙箱文件树扁平条目（含子目录全部内容；前端自行组树） */
  sandboxList: (path = '/'): Promise<{ entries: SandboxEntry[]; error?: string }> =>
    kernel().sandboxList(path).then((r) => JSON.parse(r)),
  /** 在沙箱中创建目录（可一次创建多级，父目录自动补建） */
  sandboxMkdir: (path: string): Promise<{ ok: boolean; error?: string }> =>
    kernel().sandboxMkdir(path).then((r) => JSON.parse(r)),
  /** 删除沙箱文件或目录（目录连同子项一起删除；调用前须先经用户确认） */
  sandboxRemove: (path: string): Promise<{ ok: boolean; error?: string }> =>
    kernel().sandboxRemove(path).then((r) => JSON.parse(r)),
  /** 沙箱文件历史快照摘要列表（最新在前） */
  sandboxVersions: (path: string): Promise<{ versions: SandboxVersion[]; error?: string }> =>
    kernel().sandboxVersions(path).then((r) => JSON.parse(r)),
  /** 读取沙箱文件指定历史快照的完整内容 */
  sandboxReadVersion: (path: string, index: number): Promise<{ content?: string; error?: string }> =>
    kernel().sandboxReadVersion(path, index).then((r) => JSON.parse(r)),
  /** 回滚沙箱文件到指定历史快照 */
  sandboxRestore: (path: string, index: number): Promise<{ ok: boolean; error?: string }> =>
    kernel().sandboxRestore(path, index).then((r) => JSON.parse(r)),
  /** 拉取云端 /v1/models 模型列表（Claude 走 Anthropic 鉴权头） */
  fetchModels: async (base: string, key: string, provider: string): Promise<string[]> => {
    const b = base.trim().replace(/\/$/, '')
    if (!b || !key.trim()) throw new Error('请先在设置里配置在线推理地址与 API Key')
    const headers: Record<string, string> =
      provider === 'claude'
        ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
        : { Authorization: `Bearer ${key}` }
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 8000)
    try {
      const res = await fetch(`${b}/v1/models`, { headers, signal: controller.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : []
      const ids = list
        .map((m: unknown) => (typeof m === 'string' ? m : (m as { id?: string; name?: string })?.id || (m as { name?: string })?.name))
        .filter((x: unknown): x is string => typeof x === 'string' && !!x)
      if (!ids.length) throw new Error('接口未返回模型列表')
      return Array.from(new Set(ids))
    } finally {
      window.clearTimeout(timer)
    }
  },
  /** 请求停止当前生成 / 编排 */
  stop: () => kernel().stop(),
  /** 请求编排暂停（同步发信号；执行流在下一个安全暂停点挂起） */
  orchPause: (): { ok: boolean } => JSON.parse(kernel().orchPause()),
  /** 解除编排暂停（同步发信号；未处于暂停态时 ok=false） */
  orchResume: (): { ok: boolean } => JSON.parse(kernel().orchResume()),
}
