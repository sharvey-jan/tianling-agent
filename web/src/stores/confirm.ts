import { defineStore } from 'pinia'
import { reactive } from 'vue'

interface ConfirmState {
  open: boolean
  title: string
  message: string
  confirmText: string
}

let resolver: ((ok: boolean) => void) | null = null

/** 全局确认框：以 Promise 形式等待用户选择（供 Go 内核的敏感操作回调使用）。 */
export const useConfirmStore = defineStore('confirm', {
  state: () =>
    reactive<ConfirmState>({
      open: false,
      title: '确认操作',
      message: '',
      confirmText: '确定',
    }),
  actions: {
    ask(action: string, detail = ''): Promise<boolean> {
      // 已有待确认弹窗时，直接拒绝新的请求避免堆叠
      if (this.open && resolver) return Promise.resolve(false)
      this.title = action
      this.message = detail || '确定要执行该操作吗？'
      this.confirmText = action.includes('删除') ? '删除' : '确定'
      this.open = true
      return new Promise<boolean>((resolve) => {
        resolver = resolve
      })
    },
    resolve(ok: boolean) {
      this.open = false
      const r = resolver
      resolver = null
      r?.(ok)
    },
  },
})
