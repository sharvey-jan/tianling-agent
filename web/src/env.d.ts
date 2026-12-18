/// <reference types="vite/client" />

// 注意：本文件必须保持为脚本（无顶层 import/export），
// 这样下方才是全局环境声明，*.vue 通配符模块才会生效。
declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, never>, Record<string, never>, unknown>
  export default component
}

type HostMode = 'off' | 'ask' | 'full'

interface HostRunResult {
  ok: boolean
  output: string
  error?: string
  exitCode?: number
  truncated?: boolean
}

interface HostApprovalRequest {
  id: string
  kind: 'file' | 'command' | 'mode'
  title: string
  detail: string
}

type UpdateStatus = 'idle' | 'dev' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'none' | 'error'

interface UpdateState {
  status: UpdateStatus
  currentVersion?: string
  newVersion?: string
  percent?: number
  message?: string
}

/** 桌面客户端在线更新桥（浏览器环境不存在） */
interface TianlingUpdateBridge {
  available: boolean
  version(): Promise<string>
  state(): Promise<UpdateState>
  check(): Promise<UpdateState>
  install(): Promise<boolean>
  onStatus(cb: (state: UpdateState) => void): () => void
}

/** 桌面客户端注入的本机能力桥（浏览器环境不存在） */
interface TianlingHostBridge {
  available: boolean
  /** win32 / darwin / linux */
  platform: string
  mode(): Promise<HostMode>
  setMode(mode: HostMode): Promise<HostMode>
  run(op: 'list' | 'read' | 'write' | 'search' | 'command', args: Record<string, unknown>): Promise<HostRunResult>
  /** 原生目录选择框（对话页指定会话项目目录）；结果形状同 PluginHostResult */
  pickDir(): Promise<PluginHostResult>
  resetSession(): Promise<boolean>
  onApproval(cb: (req: HostApprovalRequest) => void): () => void
  replyApproval(id: string, choice: 'once' | 'session' | 'deny'): void
}

interface PluginHostResult {
  ok: boolean
  data?: any
  error?: string
  /** 仅目录选择框：用户取消 */
  canceled?: boolean
  path?: string
}

/** 桌面客户端注入的插件专属能力桥（浏览器环境不存在）：专属目录文件读写、主进程网络请求、目录选择框 */
interface TianlingPluginBridge {
  available: boolean
  /** win32 / darwin / linux */
  platform: string
  fs(pluginId: string, op: 'read' | 'write' | 'list' | 'remove', args: Record<string, unknown>): Promise<PluginHostResult>
  net(pluginId: string, args: Record<string, unknown>): Promise<PluginHostResult>
  pickDir(): Promise<PluginHostResult>
}

interface Window {
  /** 桌面客户端标记（由本地服务注入） */
  __TIANLING_DESKTOP__?: boolean
  /** 桌面本机能力桥 */
  __tlHost?: TianlingHostBridge
  /** 桌面在线更新桥 */
  __tlUpdate?: TianlingUpdateBridge
  /** 桌面插件专属能力桥 */
  __tlPlugin?: TianlingPluginBridge
  /** Go WASM 内核暴露的 API（编译自 go/cmd/wasm） */
  tianling: {
    getConfig(): string
    setConfig(json: string): boolean
    chat(payload: string, onDelta: (chunk: string) => void): Promise<string>
    orchestrate(payload: string, onEvent: (evType: string, payload: string) => void): Promise<string>
    ingestDoc(name: string, data: Uint8Array): Promise<string>
    ingestText(name: string, text: string): Promise<string>
    extractDoc(name: string, data: Uint8Array): Promise<string>
    ragSearch(query: string, topK?: number): Promise<string>
    ragList(): string
    ragDelete(id: string): boolean
    /** 删除文档并等待索引落盘（索引 Worker 使用） */
    ragDeleteAsync(id: string): Promise<boolean>
    /** 从 IndexedDB 重新加载索引（索引 Worker 写入后热重载） */
    reloadIndex(): Promise<boolean>
    ragStats(): string
    reembed(onProgress: (done: number, total: number) => void): Promise<number>
    skills(): string
    /** 智能体可用工具/技能元信息（JSON 数组） */
    tools(): string
    /** 读取沙箱文件内容（查看/下载智能体产物） */
    sandboxRead(path: string): Promise<string>
    /** 写入沙箱文件（覆盖旧内容前自动生成历史快照） */
    sandboxWrite(path: string, content: string): Promise<string>
    /** 以 path 为根列出全沙箱文件树扁平条目（JSON：{entries:[{path,isDir,size,updatedAt}]}） */
    sandboxList(path?: string): Promise<string>
    /** 在沙箱中创建目录（可一次创建多级） */
    sandboxMkdir(path: string): Promise<string>
    /** 删除沙箱文件或目录（目录连同子项一起删除；前端须先自行确认） */
    sandboxRemove(path: string): Promise<string>
    /** 沙箱文件历史快照摘要列表（JSON：{versions:[{index,size,preview}]}） */
    sandboxVersions(path: string): Promise<string>
    /** 读取沙箱文件指定历史快照的完整内容 */
    sandboxReadVersion(path: string, index: number): Promise<string>
    /** 回滚沙箱文件到指定历史快照 */
    sandboxRestore(path: string, index: number): Promise<string>
    /** 请求停止当前的流式生成 / 编排 */
    stop(): boolean
    /** 请求编排暂停（同步发信号，执行流在下一个安全暂停点挂起） */
    orchPause(): string
    /** 解除编排暂停（同步发信号；未处于暂停态时 ok=false） */
    orchResume(): string
    /** 同步本机能力开关（off 时不再向模型暴露本机工具） */
    setHostMode(mode: HostMode): boolean
  }
  /** 前端注册的 IndexedDB KV 存储，供 Go 侧持久化调用 */
  __tlStorage: {
    get(key: string): Promise<Uint8Array | null>
    set(key: string, val: Uint8Array): Promise<void>
    del(key: string): Promise<void>
  }
  /** wasm_exec.js 提供的 Go 运行时加载器 */
  Go: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> }
}
