import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import './style.css'
import { registerStorage } from './wasm/idb'
import { loadWasm } from './wasm/loader'
import { useSettingsStore } from './stores/settings'
import { useChatStore } from './stores/chat'
import { useArtifactStore } from './stores/artifacts'
import { useConfirmStore } from './stores/confirm'
import { initTheme } from './utils/theme'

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

initTheme()

// 会话不依赖内核，立即加载
useChatStore(pinia).load()
useArtifactStore(pinia).load()

registerStorage()

const settings = useSettingsStore(pinia)
loadWasm()
  .then(async () => {
    await settings.load()
    settings.ready = true
  })
  .catch((e) => {
    settings.bootError = (e as Error).message || String(e)
  })
