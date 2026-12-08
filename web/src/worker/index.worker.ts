/**
 * 索引 Worker：独立运行一个 Go WASM 实例，负责文档解析、分块、建索引与持久化。
 * 主线程内核只做对话与检索；写入完成后主线程调用 reloadIndex 热重载索引。
 *
 * 说明：
 * - Go 侧通过 window.__tlStorage 访问 IndexedDB，这里把 self 伪装成 window 并注入同构存储；
 * - wasm_exec.js 不是 ES Module，用间接 eval 在 worker 全局作用域执行；
 * - 任何启动失败都会向主线程返回 fatal，主线程自动回退到主内核直连。
 */
interface WorkerScope {
  postMessage(msg: unknown): void
  onmessage: ((ev: MessageEvent<IndexRequest>) => void) | null
  window?: unknown
  Go?: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> }
  tianling?: WorkerKernel
  __tlStorage?: TlStorage
}

const scope = self as unknown as WorkerScope

interface WorkerKernel {
  ingestDoc(name: string, data: Uint8Array): Promise<string>
  ingestText(name: string, text: string): Promise<string>
  extractDoc(name: string, data: Uint8Array): Promise<string>
  ragDeleteAsync(id: string): Promise<boolean>
  reembed(onProgress: (done: number, total: number) => void): Promise<number>
}

interface TlStorage {
  get(key: string): Promise<Uint8Array | null>
  set(key: string, val: Uint8Array): Promise<void>
  del(key: string): Promise<void>
}

interface IndexRequest {
  id: number
  method: 'ingestDoc' | 'ingestText' | 'extractDoc' | 'deleteDoc' | 'reembed'
  name?: string
  text?: string
  data?: Uint8Array
  docId?: string
}

/* ---- IndexedDB（与 web/src/wasm/idb.ts 相同的库结构） ---- */
const DB_NAME = 'tianling'
const STORE = 'kv'

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDB()
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode)
    const req = fn(t.objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    t.oncomplete = () => db.close()
  })
}

// Go 侧固定读取 window.__tlStorage：把 self 作为 window 暴露给内核
scope.window = scope
scope.__tlStorage = {
  async get(key) {
    const v = await tx<Uint8Array | undefined>('readonly', (s) => s.get(key) as IDBRequest<Uint8Array | undefined>)
    return v ?? null
  },
  async set(key, val) {
    await tx('readwrite', (s) => s.put(val, key))
  },
  async del(key) {
    await tx('readwrite', (s) => s.delete(key))
  },
}

/* ---- WASM 启动 ---- */
let bootPromise: Promise<WorkerKernel> | null = null
let booted = false

function boot(): Promise<WorkerKernel> {
  if (!bootPromise) {
    bootPromise = (async () => {
      const src = await (await fetch('/wasm_exec.js')).text()
      // wasm_exec.js 是普通脚本：间接 eval 在 worker 全局作用域执行，注册 self.Go
      ;(0, eval)(src)
      const GoCtor = scope.Go
      if (!GoCtor) throw new Error('Go 运行时未加载')
      const resp = await fetch('/main.wasm')
      if (!resp.ok) throw new Error(`main.wasm 加载失败 (HTTP ${resp.status})`)
      const bytes = await resp.arrayBuffer()
      const go = new GoCtor()
      const { instance } = await WebAssembly.instantiate(bytes, go.importObject)
      // 内核常驻，go.run 不会 resolve
      void go.run(instance)
      const deadline = Date.now() + 20000
      while (!scope.tianling) {
        if (Date.now() > deadline) throw new Error('索引 Worker 启动超时（20s）')
        await new Promise((r) => setTimeout(r, 50))
      }
      booted = true
      return scope.tianling
    })()
    bootPromise.catch(() => {
      // 允许后续请求重新尝试（例如临时网络问题）
      bootPromise = null
    })
  }
  return bootPromise
}

async function handle(req: IndexRequest): Promise<unknown> {
  const kernel = await boot()
  switch (req.method) {
    case 'ingestDoc':
      return kernel.ingestDoc(req.name || 'document', req.data || new Uint8Array())
    case 'ingestText':
      return kernel.ingestText(req.name || 'document', req.text || '')
    case 'extractDoc':
      return kernel.extractDoc(req.name || 'document', req.data || new Uint8Array())
    case 'deleteDoc':
      return kernel.ragDeleteAsync(req.docId || '')
    case 'reembed':
      return kernel.reembed((done, total) => {
        scope.postMessage({ id: req.id, progress: { done, total } })
      })
    default:
      throw new Error(`未知的索引操作：${req.method}`)
  }
}

scope.onmessage = async (ev: MessageEvent<IndexRequest>) => {
  const req = ev.data
  try {
    const result = await handle(req)
    scope.postMessage({ id: req.id, ok: true, result })
  } catch (e) {
    scope.postMessage({
      id: req.id,
      ok: false,
      error: (e as Error)?.message || String(e),
      fatal: !booted,
    })
  }
}
