/**
 * 桌面在线更新状态：当前版本、检查/下载进度与安装入口。
 * 浏览器环境没有 __tlUpdate，状态固定为 dev（不检查更新）。
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useToastStore } from './toast'

export const useUpdateStore = defineStore('update', () => {
  const supported = typeof window !== 'undefined' && !!window.__tlUpdate?.available
  const version = ref('')
  const status = ref<UpdateStatus>(supported ? 'idle' : 'dev')
  const newVersion = ref('')
  const percent = ref(0)
  const message = ref('')
  const toast = useToastStore()

  const busy = computed(() => status.value === 'checking' || status.value === 'downloading')

  const statusText = computed(() => {
    switch (status.value) {
      case 'dev':
        return '当前环境不支持在线更新'
      case 'checking':
        return '正在检查更新…'
      case 'available':
        return newVersion.value ? `发现新版本 v${newVersion.value}，正在下载…` : '发现新版本，正在下载…'
      case 'downloading':
        return `正在下载更新 ${percent.value}%`
      case 'downloaded':
        return newVersion.value ? `新版本 v${newVersion.value} 已下载，重启后安装` : '更新已下载，重启后安装'
      case 'none':
        return '已是最新版本'
      case 'error':
        return message.value || '检查更新失败'
      default:
        return '尚未检查更新'
    }
  })

  function apply(state: UpdateState, silent = false) {
    const prev = status.value
    status.value = state.status
    if (state.currentVersion) version.value = state.currentVersion
    if (state.newVersion !== undefined) newVersion.value = state.newVersion || ''
    if (typeof state.percent === 'number') percent.value = state.percent
    message.value = state.message || ''
    if (silent) return
    if (state.status === 'downloaded' && prev !== 'downloaded') {
      toast.success(`新版本 ${newVersion.value ? `v${newVersion.value} ` : ''}已下载，可在「设置 → 关于与更新」重启安装`)
    } else if (state.status === 'available' && prev !== 'available' && prev !== 'downloading') {
      toast.info(`发现新版本 ${newVersion.value ? `v${newVersion.value} ` : ''}，正在后台下载`)
    }
  }

  async function load() {
    if (!supported) return
    version.value = await window.__tlUpdate!.version()
    apply(await window.__tlUpdate!.state(), true)
  }

  function bind(): () => void {
    if (!supported) return () => {}
    return window.__tlUpdate!.onStatus((state) => apply(state))
  }

  async function check() {
    if (!supported) return
    apply(await window.__tlUpdate!.check())
  }

  async function install(): Promise<boolean> {
    if (!supported) return false
    return window.__tlUpdate!.install()
  }

  return { supported, version, status, newVersion, percent, message, busy, statusText, load, bind, check, install }
})
