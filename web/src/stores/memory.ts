import { defineStore } from 'pinia'
import { kvGet, kvSet } from '../wasm/idb'

/** 一条长期记忆：跨会话记住的用户事实/偏好/项目背景。 */
export interface Memory {
  id: string
  content: string
  createdAt: string
  /** auto = 对话后自动提取；manual = 用户手动添加 */
  source: 'auto' | 'manual'
}

const KEY = 'memories'
const ENABLE_KEY = 'tl:memory'
/** 记忆条数上限：超出时删除最旧的 */
const MAX_ITEMS = 50

let seq = 0
const newId = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`

/**
 * 从提取调用的模型输出中解析记忆条目：容忍代码围栏与前后缀文本，
 * 只接受字符串数组，过滤空白项；非数组或解析失败返回空数组。
 */
export function parseMemoryExtract(raw: string): string[] {
  if (!raw) return []
  const s = raw.trim()
  const start = s.indexOf('[')
  const end = s.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  try {
    const data = JSON.parse(s.slice(start, end + 1))
    if (!Array.isArray(data)) return []
    return data
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => (x as string).trim())
  } catch {
    return []
  }
}

/**
 * 长期记忆：跨会话记住的用户偏好与关键事实，持久化在 IndexedDB。
 * 对话时注入内核提示词；普通对话回复完成后静默自动提取（见 chat store）。
 */
export const useMemoryStore = defineStore('memory', {
  state: () => ({
    items: [] as Memory[],
    loaded: false,
    /** 总开关：关闭后不做自动提取、不注入提示词（localStorage 持久化，默认开） */
    enabled: localStorage.getItem(ENABLE_KEY) !== '0',
  }),
  getters: {
    /** 注入提示词用的记忆内容列表 */
    contents(state): string[] {
      return state.items.map((m) => m.content)
    },
  },
  actions: {
    async load() {
      if (this.loaded) return
      this.loaded = true
      try {
        const raw = await kvGet(KEY)
        if (raw) {
          const data = JSON.parse(raw)
          const list = Array.isArray(data) ? data : data?.items
          this.items = Array.isArray(list)
            ? list.filter((m) => m && typeof m.content === 'string' && m.content.trim())
            : []
        }
      } catch {
        // 损坏数据忽略
      }
    },
    async persist() {
      try {
        await kvSet(KEY, JSON.stringify(this.items))
      } catch {
        // 配额不足时不阻断使用
      }
    },
    /** 新增一条记忆：完全相同文本去重；超出上限删除最旧。返回是否真的新增。 */
    add(content: string, source: Memory['source']): boolean {
      const text = content.trim()
      if (!text) return false
      if (this.items.some((m) => m.content === text)) return false
      this.items.unshift({ id: newId(), content: text, createdAt: new Date().toISOString(), source })
      if (this.items.length > MAX_ITEMS) this.items = this.items.slice(0, MAX_ITEMS)
      void this.persist()
      return true
    },
    remove(id: string) {
      this.items = this.items.filter((m) => m.id !== id)
      void this.persist()
    },
    clear() {
      this.items = []
      void this.persist()
    },
    setEnabled(v: boolean) {
      this.enabled = v
      try {
        localStorage.setItem(ENABLE_KEY, v ? '1' : '0')
      } catch {
        // 本地存储不可用时仅生效于当前会话
      }
    },
  },
})
