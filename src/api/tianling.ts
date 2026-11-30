/** 天灵 WASM 内核的类型化 API 封装。 */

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
  kind: 'tool' | 'skill' | 'mcp' | 'web' | 'kb' | 'file'
  display: string
  description: string
}

export interface ChatOutcome {
  result: ChatResult
  error?: string
}

export interface ChatResult {
  answer: string
  route: RouteDecision
  hits: RagHit[]
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  /** base64 dataURL 图片（多模态输入） */
  images?: string[]
}

// ---- 多智能体编排（M3） ----

export interface PlanStep {
  title: string
  detail: string
}

export interface Artifact {
  title: string
  content: string
}

export interface OrchResult {
  answer: string
  artifact: Artifact
  steps: PlanStep[]
}

export type OrchEventType =
  | 'plan'
  | 'step_start'
  | 'step_delta'
  | 'step_done'
  | 'critic'
  | 'activity'
  | 'done'
  | 'error'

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
    opts?: { route?: string; model?: string; images?: string[] },
  ): Promise<ChatOutcome> =>
    kernel()
      .chat(
        JSON.stringify({
          text,
          history,
          route: opts?.route || '',
          model: opts?.model || '',
          images: opts?.images || [],
        }),
        onDelta,
      )
      .then((r) => {
        const obj = JSON.parse(r)
        return obj.error ? (obj as ChatOutcome) : { result: obj as ChatResult }
      }),
  orchestrate: (task: string, history: ChatMessage[], onEvent: (ev: OrchEvent) => void): Promise<OrchResult> =>
    kernel()
      .orchestrate(
        JSON.stringify({ task, history }),
        (evType: string, payload: string) => onEvent({ type: evType as OrchEventType, payload: JSON.parse(payload) }),
      )
      .then((r) => JSON.parse(r)),
  ingestDoc: (name: string, data: Uint8Array): Promise<KbDoc> =>
    kernel().ingestDoc(name, data).then((r) => JSON.parse(r)),
  ingestText: (name: string, text: string): Promise<KbDoc> =>
    kernel().ingestText(name, text).then((r) => JSON.parse(r)),
  ragSearch: (query: string, topK = 5): RagHit[] => JSON.parse(kernel().ragSearch(query, topK)),
  ragList: (): KbDoc[] => JSON.parse(kernel().ragList()),
  ragDelete: (id: string) => kernel().ragDelete(id),
  ragStats: (): KbStats => JSON.parse(kernel().ragStats()),
  reembed: (onProgress: (done: number, total: number) => void): Promise<number> =>
    kernel().reembed(onProgress),
  skills: (): unknown[] => JSON.parse(kernel().skills()),
  /** 智能体可用工具/技能元信息 */
  tools: (): ToolInfo[] => JSON.parse(kernel().tools()),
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
}
