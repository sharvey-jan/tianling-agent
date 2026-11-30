import { defineStore } from 'pinia'

export interface Toast {
  id: number
  kind: 'success' | 'error' | 'info'
  text: string
}

let seq = 0

/** 轻提示（Toast）：非阻塞通知。 */
export const useToastStore = defineStore('toast', {
  state: () => ({ toasts: [] as Toast[] }),
  actions: {
    push(kind: Toast['kind'], text: string, ttl = 3200) {
      const id = ++seq
      this.toasts.push({ id, kind, text })
      setTimeout(() => this.dismiss(id), ttl)
    },
    success(text: string) { this.push('success', text) },
    error(text: string) { this.push('error', text, 5200) },
    info(text: string) { this.push('info', text) },
    dismiss(id: number) {
      this.toasts = this.toasts.filter((t) => t.id !== id)
    },
  },
})
