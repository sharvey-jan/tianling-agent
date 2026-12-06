import { defineStore } from 'pinia'
import { kvGet, kvSet } from '../wasm/idb'

export interface Workflow {
  id: string
  name: string
  task: string
  createdAt: string
  lastRunAt?: string
  runs: number
}

const KEY = 'workflows'
let seq = 0
const newId = () => `w${Date.now().toString(36)}${(seq++).toString(36)}`

/** 工作流：把一次成功编排的任务另存为可一键重跑的模板，持久化在 IndexedDB。 */
export const useWorkflowStore = defineStore('workflows', {
  state: () => ({
    items: [] as Workflow[],
    loaded: false,
  }),
  actions: {
    async load() {
      if (this.loaded) return
      this.loaded = true
      try {
        const raw = await kvGet(KEY)
        if (raw) {
          const data = JSON.parse(raw)
          const list = Array.isArray(data) ? data : data?.items
          this.items = Array.isArray(list) ? list.filter((w) => w && w.id && w.task) : []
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
    add(name: string, task: string): Workflow {
      const w: Workflow = {
        id: newId(),
        name: name.trim() || task.slice(0, 20),
        task: task.trim(),
        createdAt: new Date().toISOString(),
        runs: 0,
      }
      this.items.unshift(w)
      void this.persist()
      return w
    },
    remove(id: string) {
      this.items = this.items.filter((w) => w.id !== id)
      void this.persist()
    },
    touch(id: string) {
      const w = this.items.find((x) => x.id === id)
      if (!w) return
      w.runs += 1
      w.lastRunAt = new Date().toISOString()
      void this.persist()
    },
  },
})
