import { defineStore } from 'pinia'
import type { Artifact } from '../api/tianling'
import { kvGet, kvSet } from '../wasm/idb'

const KEY = 'artifacts'

let seq = 0
const newId = () => `a${Date.now().toString(36)}${(seq++).toString(36)}`

/** 工作记录状态：文档列表持久化在 IndexedDB。 */
export const useArtifactStore = defineStore('artifacts', {
  state: () => ({
    items: [] as (Artifact & { id: string; createdAt: string; updated: string })[],
    openId: '',
    visible: false,
  }),
  getters: {
    active(state) {
      return state.items.find((a) => a.id === state.openId)
    },
  },
  actions: {
    async load() {
      try {
        const raw = await kvGet(KEY)
        if (raw) this.items = JSON.parse(raw) ?? []
      } catch {
        // 忽略损坏数据
      }
      this.items = this.items.filter((a) => a && a.id)
    },
    async persist() {
      try {
        await kvSet(KEY, JSON.stringify(this.items))
      } catch {
        // 配额不足等场景静默
      }
    },
    /** 新建或按标题合并文档（不自动打开工作记录），返回 id。 */
    upsert(title: string, content: string): string {
      const now = new Date().toISOString()
      const exist = this.items.find((a) => a.title === title && a.title !== '')
      if (exist) {
        exist.content = content
        exist.updated = now
        return exist.id
      }
      const item = { id: newId(), title: title || '未命名文档', content, createdAt: now, updated: now }
      this.items.unshift(item)
      this.persist()
      return item.id
    },
    /** 新建或按标题合并文档，返回 id；成功后打开工作记录。 */
    add(title: string, content: string): string {
      const id = this.upsert(title, content)
      this.openId = id
      this.visible = true
      return id
    },
    update(id: string, content: string) {
      const a = this.items.find((x) => x.id === id)
      if (a) {
        a.content = content
        a.updated = new Date().toISOString()
        this.persist()
      }
    },
    rename(id: string, title: string) {
      const a = this.items.find((x) => x.id === id)
      if (a) {
        a.title = title || a.title
        this.persist()
      }
    },
    remove(id: string) {
      this.items = this.items.filter((a) => a.id !== id)
      if (this.openId === id) this.openId = this.items[0]?.id ?? ''
      if (!this.items.length) this.visible = false
      this.persist()
    },
    open(id: string) {
      this.openId = id
      this.visible = true
    },
    close() {
      this.visible = false
    },
  },
})

/** 触发浏览器下载 .md 文件。 */
export function downloadArtifact(title: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const el = document.createElement('a')
  el.href = url
  el.download = (title || '天灵文档').replace(/[\\/:*?"<>|]/g, '_') + '.md'
  el.click()
  URL.revokeObjectURL(url)
}
