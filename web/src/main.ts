import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import './style.css'
// 数学公式样式（KaTeX，含字体）：渲染逻辑在 utils/md
import 'katex/dist/katex.min.css'
import { registerStorage } from './wasm/idb'
import { loadWasm } from './wasm/loader'
import { useSettingsStore } from './stores/settings'
import { useChatStore } from './stores/chat'
import { useArtifactStore } from './stores/artifacts'
import { useWorkflowStore } from './stores/workflows'
import { useConfirmStore } from './stores/confirm'
import { usePlanReviewStore } from './stores/planReview'
import { useHostStore } from './stores/host'
import { useUpdateStore } from './stores/update'
import { initTheme } from './utils/theme'
import { mergeDesktopMcp } from './utils/hostMcp'
import { PRODUCT_TITLE } from './config/app'

document.title = PRODUCT_TITLE

const app = createApp(App)
const pinia = createPinia()
app.use(pinia)
// 先挂载界面（显示"内核启动中"状态），再异步启动 Go WASM 内核
app.mount('#app')

// 敏感操作确认桥：Go 内核调用 __tlConfirm(action, detail) 返回 Promise<boolean>
const confirmStore = useConfirmStore(pinia)
;(window as unknown as { __tlConfirm: (action: string, detail: string) => Promise<boolean> }).__tlConfirm = (
  action: string,
  detail: string,
) => confirmStore.ask(action, detail)

// 计划确认桥：Go 内核在规划完成后调用，返回修改后的计划 JSON；取消返回 null
const planReview = usePlanReviewStore(pinia)
;(window as unknown as { __tlPlanReview: (raw: string) => Promise<string | null> }).__tlPlanReview = (
  raw: string,
) => planReview.ask(raw)

initTheme()

// 会话不依赖内核，立即加载
useChatStore(pinia).load()
useArtifactStore(pinia).load()
useWorkflowStore(pinia).load()

registerStorage()

const settings = useSettingsStore(pinia)

// 桌面本机能力：读取权限模式、订阅审批请求；浏览器环境为 no-op
const host = useHostStore(pinia)
host.bindApprovals()
const hostReady = host.load()

// 桌面在线更新：订阅后台检查/下载状态；浏览器环境为 no-op
const updates = useUpdateStore(pinia)
updates.bind()
void updates.load()

loadWasm()
  .then(async () => {
    await hostReady
    await settings.load()
    settings.ready = true
    host.syncKernel()
    // 迁移：旧版本仅合并了「Windows 桌面操作」，本机能力开启时补上内置 ADB 模拟器 MCP
    if (host.supported && settings.config && host.mode !== 'off') {
      const cur = settings.config.mcpServers ?? ''
      const merged = mergeDesktopMcp(cur, true, host.isWindows)
      if (merged !== cur) await settings.save({ ...settings.config, mcpServers: merged })
    }
  })
  .catch((e) => {
    settings.bootError = (e as Error).message || String(e)
  })

// PWA：仅浏览器生产环境注册 Service Worker（离线可用）；开发环境与桌面客户端不注册，
// 桌面端由本地服务注入 __TIANLING_DESKTOP__，避免升级后命中旧缓存
const isDesktop = (window as Window & { __TIANLING_DESKTOP__?: boolean }).__TIANLING_DESKTOP__ === true
if (import.meta.env.PROD && !isDesktop && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then(async (reg) => {
        // 等 SW 激活后，把本次加载用到的同源静态资源（含 hashed assets）补进缓存
        await navigator.serviceWorker.ready
        const urls = performance
          .getEntriesByType('resource')
          .map((e) => e.name)
          .filter((u) => {
            try {
              const parsed = new URL(u, location.href)
              return (
                parsed.origin === location.origin &&
                !parsed.pathname.startsWith('/api/')
              )
            } catch {
              return false
            }
          })
        reg.active?.postMessage({ type: 'cache-urls', urls })
      })
      .catch(() => {
        /* SW 注册失败不影响在线使用 */
      })
  })
}
