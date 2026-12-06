/**
 * 桌面本机能力状态：权限模式、审批请求与当前运行会话的授权重置。
 * 浏览器环境（无 window.__tlHost）时 supported=false，所有入口按关闭处理。
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useHostStore = defineStore('host', () => {
  const supported = typeof window !== 'undefined' && !!window.__tlHost?.available
  /** 桌面操作 MCP 仅 Windows（uia-mcp）可用 */
  const isWindows = supported && window.__tlHost!.platform === 'win32'
  const mode = ref<HostMode>('off')
  const loaded = ref(!supported)
  /** 当前等待用户处理的审批请求（同一时间只显示一个） */
  const pending = ref<HostApprovalRequest | null>(null)
  /** 桌面操作 MCP 是否随本机能力启用（由设置页维护） */
  const desktopMcp = ref(false)

  /** 同步开关给 Go 内核：off 时不再向模型暴露本机工具。 */
  function syncKernel() {
    try {
      window.tianling?.setHostMode?.(mode.value)
    } catch {
      // 内核尚未就绪时忽略，main.ts 会在内核加载完成后再次同步
    }
  }

  async function load() {
    if (!supported) return
    mode.value = await window.__tlHost!.mode()
    loaded.value = true
    syncKernel()
  }

  async function setMode(next: HostMode): Promise<HostMode> {
    if (!supported) return mode.value
    mode.value = await window.__tlHost!.setMode(next)
    syncKernel()
    return mode.value
  }

  /** 订阅主进程审批事件，返回取消订阅函数 */
  function bindApprovals(): () => void {
    if (!supported) return () => {}
    return window.__tlHost!.onApproval((req) => {
      pending.value = req
    })
  }

  function reply(choice: 'once' | 'session' | 'deny') {
    if (!pending.value) return
    window.__tlHost?.replyApproval(pending.value.id, choice)
    pending.value = null
  }

  /** 新一轮工作模式开始时清空「本次运行始终允许」授权 */
  async function resetSession() {
    pending.value = null
    if (supported) await window.__tlHost!.resetSession()
  }

  return { supported, isWindows, mode, loaded, pending, desktopMcp, load, setMode, bindApprovals, reply, resetSession, syncKernel }
})
