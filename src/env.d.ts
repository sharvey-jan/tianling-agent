/// <reference types="vite/client" />

// 注意：本文件必须保持为脚本（无顶层 import/export），
// 这样下方才是全局环境声明，*.vue 通配符模块才会生效。
declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, never>, Record<string, never>, unknown>
  export default component
}

interface Window {
  /** Go WASM 内核暴露的 API（编译自 go/cmd/wasm） */
  tianling: {
    getConfig(): string
    setConfig(json: string): boolean
    chat(payload: string, onDelta: (chunk: string) => void): Promise<string>
    orchestrate(payload: string, onEvent: (evType: string, payload: string) => void): Promise<string>
    ingestDoc(name: string, data: Uint8Array): Promise<string>
    ingestText(name: string, text: string): Promise<string>
    ragSearch(query: string, topK?: number): string
    ragList(): string
    ragDelete(id: string): boolean
    ragStats(): string
    reembed(onProgress: (done: number, total: number) => void): Promise<number>
    skills(): string
    /** 智能体可用工具/技能元信息（JSON 数组） */
    tools(): string
    /** 请求停止当前的流式生成 / 编排 */
    stop(): boolean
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
