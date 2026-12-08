/**
 * 索引 Worker 客户端：把文档解析 / 建索引 / 删除 / 向量化放到 Worker，
 * 主线程界面不被大文档阻塞。所有写操作完成后通知主内核热重载索引。
 *
 * 回退策略：Worker 不可用或启动致命失败时，自动改用 window.tianling 直连，
 * 保证功能不退化。写操作串行执行，避免 Worker 内索引并发写。
 */

interface WorkerReply {
  id: number
  ok?: boolean
  result?: unknown
  error?: string
  fatal?: boolean
  progress?: { done: number; total: number }
}

interface Payload {
  name?: string
  text?: string
  data?: Uint8Array
  docId?: string
}

type Method = 'ingestDoc' | 'ingestText' | 'extractDoc' | 'deleteDoc' | 'reembed'
type Progress = (done: number, total: number) => void

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  onProgress?: Progress
}

class IndexWorkerClient {
  private worker: Worker | null = null
  private seq = 0
  private pending = new Map<number, Pending>()
  private queue: Promise<unknown> = Promise.resolve()
  private fallback = false
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private readonly idleMs = 60_000

  ingestDoc(name: string, data: Uint8Array): Promise<string> {
    return this.run(() => this.mutate('ingestDoc', { name, data }, [data.buffer as ArrayBuffer])) as Promise<string>
  }

  ingestText(name: string, text: string): Promise<string> {
    return this.run(() => this.mutate('ingestText', { name, text })) as Promise<string>
  }

  extractDoc(name: string, data: Uint8Array): Promise<string> {
    return this.run(async () => {
      const { value } = await this.call('extractDoc', { name, data }, [data.buffer as ArrayBuffer])
      return value
    }) as Promise<string>
  }

  deleteDoc(id: string): Promise<boolean> {
    return this.run(() => this.mutate('deleteDoc', { docId: id })) as Promise<boolean>
  }

  reembed(onProgress: Progress): Promise<number> {
    return this.run(() => this.mutate('reembed', {}, undefined, onProgress)) as Promise<number>
  }

  /** 串行执行，避免同一时刻多个写操作交叉。 */
  private run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => task(), () => task())
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async mutate(
    method: Method,
    payload: Payload,
    transfer?: Transferable[],
    onProgress?: Progress,
  ): Promise<unknown> {
    const { value, worker } = await this.call(method, payload, transfer, onProgress)
    if (worker) await this.reloadMain()
    return value
  }

  private async call(
    method: Method,
    payload: Payload,
    transfer?: Transferable[],
    onProgress?: Progress,
  ): Promise<{ value: unknown; worker: boolean }> {
    if (this.fallback || typeof Worker === 'undefined') {
      return { value: await this.direct(method, payload, onProgress), worker: false }
    }
    const worker = this.ensureWorker()
    if (!worker) return { value: await this.direct(method, payload, onProgress), worker: false }
    try {
      const value = await this.post(worker, method, payload, transfer, onProgress)
      return { value, worker: true }
    } catch (e) {
      // 启动阶段的致命错误：永久回退主线程
      if ((e as Error & { fatal?: boolean }).fatal) {
        console.warn('[tianling] 索引 Worker 不可用，回退主线程：', e)
        this.fallback = true
        this.disposeWorker()
        return { value: await this.direct(method, payload, onProgress), worker: false }
      }
      throw e
    }
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker
    try {
      const worker = new Worker(new URL('../worker/index.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (ev) => this.onMessage(ev.data as WorkerReply)
      worker.onerror = (ev) => {
        const err = new Error(ev.message || '索引 Worker 异常')
        for (const p of this.pending.values()) p.reject(err)
        this.pending.clear()
        this.disposeWorker()
      }
      this.worker = worker
      return worker
    } catch (e) {
      console.warn('[tianling] 索引 Worker 创建失败，回退主线程：', e)
      this.fallback = true
      return null
    }
  }

  private post(
    worker: Worker,
    method: Method,
    payload: Payload,
    transfer?: Transferable[],
    onProgress?: Progress,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      this.pending.set(id, { resolve, reject, onProgress })
      this.clearIdle()
      try {
        worker.postMessage({ id, method, ...payload }, transfer || [])
      } catch (e) {
        this.pending.delete(id)
        this.scheduleIdle()
        reject(e as Error)
      }
    })
  }

  private onMessage(msg: WorkerReply): void {
    if (msg.progress) {
      this.pending.get(msg.id)?.onProgress?.(msg.progress.done, msg.progress.total)
      return
    }
    const pending = this.pending.get(msg.id)
    if (!pending) return
    this.pending.delete(msg.id)
    if (msg.ok) {
      pending.resolve(msg.result)
    } else {
      const err = new Error(msg.error || '索引操作失败') as Error & { fatal?: boolean }
      err.fatal = msg.fatal
      pending.reject(err)
    }
    this.scheduleIdle()
  }

  /** Worker 空闲一段时间后销毁，释放第二个 WASM 实例与索引副本占用的内存。 */
  private scheduleIdle(): void {
    if (this.pending.size) return
    this.clearIdle()
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0) this.disposeWorker()
    }, this.idleMs)
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private disposeWorker(): void {
    this.clearIdle()
    this.worker?.terminate()
    this.worker = null
  }

  private async reloadMain(): Promise<void> {
    const t = window.tianling
    if (typeof t?.reloadIndex !== 'function') return
    try {
      await t.reloadIndex()
    } catch (e) {
      console.warn('[tianling] 索引热重载失败：', e)
    }
  }

  private async direct(method: Method, payload: Payload, onProgress?: Progress): Promise<unknown> {
    const t = window.tianling
    switch (method) {
      case 'ingestDoc':
        return t.ingestDoc(payload.name || 'document', payload.data || new Uint8Array())
      case 'ingestText':
        return t.ingestText(payload.name || 'document', payload.text || '')
      case 'extractDoc':
        return t.extractDoc(payload.name || 'document', payload.data || new Uint8Array())
      case 'deleteDoc':
        return t.ragDelete(payload.docId || '')
      case 'reembed':
        return t.reembed(onProgress || (() => {}))
    }
  }
}

export const indexClient = new IndexWorkerClient()
