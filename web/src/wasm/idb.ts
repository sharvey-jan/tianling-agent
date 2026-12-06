/**
 * IndexedDB KV 存储，注册到 window.__tlStorage 供 Go WASM 侧持久化调用。
 * 用于保存：配置(config)、知识库索引(rag:index)。
 */
const DB_NAME = 'tianling'
const STORE = 'kv'

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE)
      }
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

export function registerStorage(): void {
  window.__tlStorage = {
    async get(key: string) {
      const v = await tx<Uint8Array | undefined>('readonly', (s) => s.get(key) as IDBRequest<Uint8Array | undefined>)
      return v ?? null
    },
    async set(key: string, val: Uint8Array) {
      await tx('readwrite', (s) => s.put(val, key))
    },
    async del(key: string) {
      await tx('readwrite', (s) => s.delete(key))
    },
  }
}

// ---- 文本 KV 便捷封装（多会话等前端自有数据使用） ----

const enc = new TextEncoder()
const dec = new TextDecoder()

// ---- 原始对象存取（结构化克隆）：用于保存 CryptoKey 等不可文本化的值 ----

export async function objGet<T = unknown>(key: string): Promise<T | undefined> {
  return tx<T | undefined>('readonly', (s) => s.get(key) as IDBRequest<T | undefined>)
}

export async function objSet(key: string, val: unknown): Promise<void> {
  await tx('readwrite', (s) => s.put(val, key))
}

export async function kvGet(key: string): Promise<string | null> {
  const v = await tx<Uint8Array | undefined>('readonly', (s) => s.get(key) as IDBRequest<Uint8Array | undefined>)
  return v ? dec.decode(v) : null
}

export async function kvSet(key: string, val: string): Promise<void> {
  await tx('readwrite', (s) => s.put(enc.encode(val), key))
}

export async function kvDel(key: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(key))
}
