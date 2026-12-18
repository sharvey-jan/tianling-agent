<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useSettingsStore } from './stores/settings'
import { useChatStore } from './stores/chat'
import { usePluginStore } from './stores/plugins'
import { onNavigate } from './plugins/bus'
import { startScheduler } from './plugins/scheduler'
import { theme } from './utils/theme'
import { fmtTokens, usageTotal } from './utils/format'
import ChatPanel from './components/ChatPanel.vue'
import KbPanel from './components/KbPanel.vue'
import SkillsPanel from './components/SkillsPanel.vue'
import McpPanel from './components/McpPanel.vue'
import PluginDev from './components/PluginDev.vue'
import SandboxPanel from './components/SandboxPanel.vue'
import SettingsModal from './components/SettingsModal.vue'
import ToastHost from './components/ToastHost.vue'
import ArtifactCanvas from './components/ArtifactCanvas.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import CommandPalette from './components/CommandPalette.vue'
import TokenDashboard from './components/TokenDashboard.vue'
import GlobalConfirm from './components/GlobalConfirm.vue'
import ApprovalDialog from './components/ApprovalDialog.vue'
import PlanReview from './components/PlanReview.vue'
import { ASSISTANT_NAME, BRAND_NAME } from './config/app'
import PluginPage from './components/plugin/PluginPage.vue'
import PluginFloating from './components/plugin/PluginFloating.vue'
import PluginIcon from './components/plugin/PluginIcon.vue'

type Tab = 'chat' | 'files' | 'kb' | 'skills' | 'mcp' | 'pluginDev' | 'plugin'

const settings = useSettingsStore()
const chat = useChatStore()
const plugins = usePluginStore()
const tab = ref<Tab>('chat')
/** 当前打开的插件导航页（tab === 'plugin' 时生效）。 */
const activePluginPage = ref<{ pluginId: string; pageId: string } | null>(null)
const pendingSession = ref<string | null>(null)

/* ---- 窄屏抽屉（≤820px）：左侧栏变为滑入抽屉，纯 transform + open 状态 ---- */
const drawerOpen = ref(false)
function setTab(t: Tab) {
  tab.value = t
  drawerOpen.value = false
}
function openPluginPage(p: { pluginId: string; id: string }) {
  activePluginPage.value = { pluginId: p.pluginId, pageId: p.id }
  tab.value = 'plugin'
  drawerOpen.value = false
}
function isPluginPageActive(p: { pluginId: string; id: string }) {
  const cur = activePluginPage.value
  return tab.value === 'plugin' && !!cur && cur.pluginId === p.pluginId && cur.pageId === p.id
}
function selectSession(id: string) {
  chat.switchSession(id)
  drawerOpen.value = false
}
function createSession() {
  chat.createSession()
  drawerOpen.value = false
}
/* 打开时锁定 body 滚动，防止抽屉下方内容跟随滚动 */
watch(drawerOpen, (v) => {
  document.body.style.overflow = v ? 'hidden' : ''
})
/* 回到桌面宽度（>820px）时自动收起抽屉 */
const desktopMq = window.matchMedia('(min-width: 821px)')
function onDesktopMq(e: MediaQueryListEvent) {
  if (e.matches) drawerOpen.value = false
}

function askRemoveSession(id: string) {
  pendingSession.value = id
}
function confirmRemoveSession() {
  if (pendingSession.value) chat.removeSession(pendingSession.value)
  pendingSession.value = null
}
const pendingSessionTitle = () =>
  chat.sessions.find((s) => s.id === pendingSession.value)?.title ?? ''

/* ---- 会话重命名 ---- */
const editingId = ref<string | null>(null)
const draftTitle = ref('')
const titleInput = ref<HTMLInputElement | HTMLInputElement[] | null>(null)

function startRename(s: { id: string; title: string }) {
  editingId.value = s.id
  draftTitle.value = s.title
  nextTick(() => {
    const raw = titleInput.value
    const el = Array.isArray(raw) ? raw[0] : raw
    el?.focus()
    el?.select()
  })
}
function commitRename() {
  const id = editingId.value
  if (!id) return
  const title = draftTitle.value.trim()
  if (title) chat.renameSession(id, title)
  editingId.value = null
}
function cancelRename() {
  editingId.value = null
}

// 深色主题用白描边 logo，浅色主题用朱砂彩色 logo
const logoSrc = () => (theme.value === 'dark' ? '/light-logo.png' : '/color-logo.png')

/* ---- 全局命令面板（Ctrl+K / Cmd+K）：搜索会话与消息、快捷命令 ---- */
const paletteOpen = ref(false)
/* ---- 用量统计弹窗 ---- */
const dashOpen = ref(false)
const kbdHint = /mac/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K'

function onGlobalKey(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    paletteOpen.value = !paletteOpen.value
  } else if (e.key === 'Escape') {
    if (paletteOpen.value) paletteOpen.value = false
    else if (drawerOpen.value) drawerOpen.value = false
  }
}
let offPluginNavigate: (() => void) | null = null

onMounted(() => {
  window.addEventListener('keydown', onGlobalKey)
  desktopMq.addEventListener('change', onDesktopMq)
  // 加载插件并应用持久化布局；插件 switchTab 通过总线回到宿主导航；
  // 插件加载完成后启动后台任务调度器（补跑错过的任务，之后定时轮询）
  void plugins.load().then(() => {
    plugins.applyLayout()
    startScheduler()
  })
  offPluginNavigate = onNavigate((t) => setTab(t))
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKey)
  desktopMq.removeEventListener('change', onDesktopMq)
  offPluginNavigate?.()
  offPluginNavigate = null
  document.body.style.overflow = ''
})

// 布局变化（插件 setLayout / 用户恢复默认）实时写入 CSS 变量。
// 用 JSON 字符串做 watch 源：applyLayout 内部会规范化并重新赋值 layout，
// 直接深监听对象会因引用变化反复触发，这里只在内容真正变化时应用。
watch(() => JSON.stringify(plugins.layout), () => plugins.applyLayout())

/* ---- 离线状态：侧栏底部小徽标，不醒目、不打断 ---- */
const online = ref(navigator.onLine)
window.addEventListener('online', () => (online.value = true))
window.addEventListener('offline', () => (online.value = false))

/* ---- 会话累计 token 用量（遍历消息求和，纯前端统计） ---- */
const sessionTokens = computed<Record<string, number>>(() => {
  const out: Record<string, number> = {}
  for (const s of chat.sessions) {
    let total = 0
    for (const m of s.messages) total += usageTotal(m.usage)
    if (total > 0) out[s.id] = total
  }
  return out
})
</script>

<template>
  <div :class="['layout', { 'drawer-open': drawerOpen }]">
    <!-- 窄屏顶栏：仅 ≤820px 显示，汉堡按钮打开侧栏抽屉 -->
    <header class="mobile-bar">
      <button class="burger" title="打开导航" aria-label="打开导航抽屉" @click="drawerOpen = true">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 6h16" class="mb-line" />
          <path d="M4 12h16" class="mb-line" />
          <path d="M4 18h16" class="mb-line" />
        </svg>
      </button>
      <img class="mb-logo" :src="logoSrc()" alt="" aria-hidden="true" />
      <span class="mb-title display">{{ BRAND_NAME }}</span>
    </header>

    <!-- 侧栏折叠后的左上角展开按钮（仅桌面端；窄屏使用顶栏汉堡） -->
    <button
      v-if="plugins.layout.sidebarCollapsed"
      class="sidebar-expand"
      type="button"
      title="展开侧栏"
      aria-label="展开侧栏"
      @click="plugins.setLayout({ sidebarCollapsed: false })"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 6h16" class="ico-stroke" />
        <path d="M4 12h16" class="ico-stroke" />
        <path d="M4 18h16" class="ico-stroke" />
      </svg>
    </button>

    <aside v-show="!plugins.layout.sidebarCollapsed || drawerOpen" class="sidebar">
      <div class="brand rise-in">
        <img class="logo" :src="logoSrc()" :alt="BRAND_NAME" />
        <div>
          <div class="brand-sub">{{ ASSISTANT_NAME }}</div>
        </div>
      </div>

      <button class="side-search rise-in" style="animation-delay: 20ms" title="全局搜索（Ctrl+K）" @click="paletteOpen = true">
        <svg class="ss-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2" />
          <path d="M20 20l-3.2-3.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
        <span class="ss-text">搜索会话与消息</span>
        <span class="ss-kbd">{{ kbdHint }}</span>
      </button>

      <nav class="nav rise-in" style="animation-delay: 40ms">
        <button :class="{ active: tab === 'chat' }" @click="setTab('chat')">对话</button>
        <button :class="{ active: tab === 'files' }" @click="setTab('files')">
          <svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
              class="ico-stroke"
            />
          </svg>
          文件
        </button>
        <button :class="{ active: tab === 'kb' }" @click="setTab('kb')">知识库</button>
        <button :class="{ active: tab === 'skills' }" @click="setTab('skills')">技能</button>
        <button :class="{ active: tab === 'mcp' }" @click="setTab('mcp')">MCP</button>
        <button :class="{ active: tab === 'pluginDev' }" @click="setTab('pluginDev')">
          <span class="nav-label">插件开发</span>
        </button>
        <template v-for="p in plugins.navPages" :key="`${p.pluginId}:${p.id}`">
          <button :class="{ active: isPluginPageActive(p) }" :title="p.title" @click="openPluginPage(p)">
            <PluginIcon class="nav-ico" :name="p.icon" :size="14" />
            <span class="nav-label">{{ p.title }}</span>
          </button>
        </template>
      </nav>

      <div class="sessions rise-in" style="animation-delay: 80ms">
        <div class="sessions-head">
          <span>会话</span>
          <button class="new-btn" title="新建会话" @click="createSession()">＋</button>
        </div>
        <div class="session-list">
          <div
            v-for="s in chat.sessions"
            :key="s.id"
            :class="['session', { active: s.id === chat.activeId }]"
            @click="selectSession(s.id)"
          >
            <span v-if="editingId === s.id" class="s-title">
              <input
                ref="titleInput"
                v-model="draftTitle"
                class="s-edit"
                @click.stop
                @keydown.enter.prevent="commitRename"
                @keydown.esc.prevent="cancelRename"
                @keydown.stop
                @blur="commitRename"
              />
            </span>
            <span v-else class="s-title" title="双击重命名" @dblclick.stop="startRename(s)">{{ s.title }}</span>
            <span
              v-if="sessionTokens[s.id]"
              class="s-tokens"
              title="会话累计 token 用量"
            >{{ fmtTokens(sessionTokens[s.id]) }}</span>
            <button
              v-if="editingId !== s.id"
              class="s-edit-btn"
              title="重命名"
              @click.stop="startRename(s)"
            >
              ✎
            </button>
            <button class="s-del" title="删除会话" @click.stop="askRemoveSession(s.id)">✕</button>
          </div>
        </div>
      </div>

      <div class="sidebar-foot">
        <div class="status">
          <span v-if="settings.bootError" class="badge danger">内核加载失败</span>
          <span v-else-if="!settings.ready" class="badge">内核启动中…</span>
          <span
            v-if="!online"
            class="badge warn"
            title="网络已断开；会话、知识库等本地数据仍可使用"
          >离线模式</span>
        </div>
        <div class="foot-actions">
          <button class="ghost side-stat" title="Token 用量统计" @click="dashOpen = true">
            <svg class="stat-ico" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 20v-6" class="ico-stroke" />
              <path d="M12 20V6" class="ico-stroke" />
              <path d="M19 20v-9" class="ico-stroke" />
            </svg>
            <span>用量统计</span>
          </button>
          <button class="ghost side-setting" @click="settings.openSettings()">⚙ 设置</button>
        </div>
      </div>
    </aside>

    <!-- 抽屉遮罩：点击关闭，仅 ≤820px 显示 -->
    <div class="drawer-mask" :class="{ open: drawerOpen }" aria-hidden="true" @click="drawerOpen = false" />

    <main class="main">
      <div v-if="settings.bootError" class="boot-error rise-in">
        <p><b>智能体内核加载失败</b></p>
        <p class="err">{{ settings.bootError }}</p>
        <p class="hint">请先运行 start.bat / start.sh 完成 WASM 编译，再重新打开。</p>
      </div>
      <ChatPanel v-show="tab === 'chat'" />
      <SandboxPanel v-show="tab === 'files'" :active="tab === 'files'" />
      <KbPanel v-show="tab === 'kb'" />
      <SkillsPanel v-show="tab === 'skills'" />
      <McpPanel v-show="tab === 'mcp'" />
      <PluginDev v-show="tab === 'pluginDev'" />
      <PluginPage
        v-if="tab === 'plugin' && activePluginPage"
        :plugin-id="activePluginPage.pluginId"
        :page-id="activePluginPage.pageId"
      />
    </main>

    <SettingsModal v-if="settings.settingsOpen" />
    <CommandPalette :open="paletteOpen" @close="paletteOpen = false" @navigate="setTab($event)" />
    <PluginFloating />
    <TokenDashboard :open="dashOpen" @close="dashOpen = false" />
    <ArtifactCanvas />
    <ToastHost />
    <GlobalConfirm />
    <ApprovalDialog />
    <PlanReview />
    <ConfirmDialog
      :open="!!pendingSession"
      title="删除会话"
      :message="`确定删除会话「${pendingSessionTitle()}」？删除后不可恢复。`"
      @confirm="confirmRemoveSession"
      @cancel="pendingSession = null"
    />
  </div>
</template>

<style scoped>
.layout { display: flex; height: 100%; }

/* 窄屏顶栏与抽屉遮罩：桌面端不渲染显示 */
.mobile-bar { display: none; }
.drawer-mask { display: none; }

/* 侧栏折叠后的展开按钮（固定在左上角，低于各类弹窗） */
.sidebar-expand {
  position: fixed;
  top: 10px;
  left: 10px;
  z-index: 60;
  width: 34px;
  height: 34px;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: var(--panel);
  border: 1px solid var(--border);
  color: var(--text-2);
  box-shadow: var(--shadow-1);
  transition: color 0.15s var(--ease-out), border-color 0.15s var(--ease-out);
}
.sidebar-expand:hover { color: var(--text); border-color: var(--border-strong); }
.sidebar-expand svg { width: 17px; height: 17px; }

/* 墨色书脊：两种主题固定墨底，朱砂做活动印记 */
.sidebar {
  width: var(--sidebar-w, 232px);
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  background: var(--side-bg);
  color: var(--side-fg);
  padding: 18px 12px 14px;
  border-right: 1px solid var(--side-border);
}
.brand { display: flex; align-items: center; gap: 10px; padding: 0 6px; }
.logo {
  width: 40px;
  height: 40px;
  object-fit: contain;
  flex: 0 0 auto;
}
.brand-name { font-size: 24px; line-height: 1.1; color: var(--side-title); }
.brand-sub { font-size: 18px; color: var(--side-muted); letter-spacing: 0.08em; margin-top: 3px; }

/* 侧栏搜索入口：伪输入框样式，点击打开命令面板 */
.side-search {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  font-size: 12.5px;
  color: var(--side-muted);
  background: var(--side-hover);
  border: 1px solid transparent;
  border-radius: 8px;
  text-align: left;
}
.side-search:hover { color: var(--side-title); border-color: var(--side-active-bar); }
.ss-icon { width: 13px; height: 13px; flex: 0 0 auto; }
.ss-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ss-kbd {
  flex: 0 0 auto;
  font-size: 10px;
  line-height: 1;
  padding: 3px 6px;
  border-radius: 5px;
  border: 1px solid var(--side-border);
  color: var(--side-muted);
}

.nav { display: flex; flex-direction: column; gap: 2px; }
.nav button {
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  background: transparent;
  border: none;
  border-left: 2px solid transparent;
  border-radius: 0 8px 8px 0;
  color: var(--side-fg);
  padding: 8px 12px;
  font-size: 13px;
  letter-spacing: 0.02em;
}
.nav-ico { width: 14px; height: 14px; flex: 0 0 auto; }
.nav-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav button:hover {
  color: var(--side-title);
  background: var(--side-hover);
  border-left-color: var(--side-muted);
}
.nav button.active {
  background: var(--side-active-bg);
  color: var(--side-active-fg);
  border-left-color: var(--side-active-bar);
  font-weight: 600;
}

.sessions { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
.sessions-head {
  display: flex; align-items: center; justify-content: space-between;
  color: var(--side-muted); font-size: 11px; letter-spacing: 0.1em;
  padding: 0 8px;
}
.new-btn {
  width: 22px; height: 22px; padding: 0;
  display: grid; place-items: center;
  background: transparent; border-color: transparent; color: var(--side-muted);
  border-radius: 6px;
}
.new-btn:hover { color: var(--side-title); background: var(--side-hover); }
.session-list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.session {
  position: relative;
  display: flex; align-items: center; gap: 6px;
  padding: 7px 8px 7px 12px;
  color: var(--side-fg); cursor: pointer; font-size: 12.5px;
  border-radius: 8px;
  transition: background 0.15s var(--ease-out), color 0.15s var(--ease-out);
}
.session::before {
  content: '';
  position: absolute;
  left: 4px; top: 50%;
  width: 3px; height: 0;
  border-radius: 2px;
  background: var(--side-active-bar);
  transform: translateY(-50%);
  transition: height 0.2s var(--ease-out);
}
.session:hover { background: var(--side-hover); color: var(--side-title); }
.session.active { background: var(--side-active-bg); color: var(--side-active-fg); }
.session.active::before { height: 16px; }
.s-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s-edit {
  width: 100%;
  min-width: 0;
  padding: 2px 6px;
  font-size: 13px;
  color: var(--side-title);
  background: var(--side-hover);
  border: 1px solid var(--side-active-bar);
  border-radius: 5px;
}
.s-edit:focus { outline: none; box-shadow: 0 0 0 2px var(--side-active-bg); }
.s-edit-btn {
  flex: 0 0 auto; width: 18px; height: 18px; padding: 0;
  display: grid; place-items: center;
  font-size: 11px; background: transparent; border-color: transparent;
  color: var(--side-muted); opacity: 0; transition: opacity 0.12s;
  border-radius: 5px;
}
.session:hover .s-edit-btn { opacity: 1; }
.s-edit-btn:hover { color: var(--side-title); background: var(--side-hover); }
.s-del {
  flex: 0 0 auto; width: 18px; height: 18px; padding: 0;
  display: grid; place-items: center;
  font-size: 10px; background: transparent; border-color: transparent;
  color: var(--side-muted); opacity: 0; transition: opacity 0.12s;
  border-radius: 5px;
}
.session:hover .s-del { opacity: 1; }
.s-del:hover { color: var(--seal); background: rgba(192, 53, 31, 0.12); }
/* 会话累计 token：小字号、次要色，不喧宾夺主 */
.s-tokens {
  flex: none;
  font-size: 10px;
  line-height: 1;
  padding: 3px 6px;
  border-radius: 999px;
  color: var(--side-muted);
  background: var(--side-hover);
}

.sidebar-foot { display: flex; flex-direction: column; gap: 8px; }
.sidebar-foot .status { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; min-width: 0; }
.foot-actions { display: flex; gap: 8px; }
.foot-actions > button {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.sidebar-foot .side-setting { color: var(--side-muted); border-color: transparent; text-align: center; padding: 7px 10px; }
.sidebar-foot .side-setting:hover { color: var(--side-title); background: var(--side-hover); border-color: transparent; }
.sidebar-foot .side-stat { color: var(--side-muted); border-color: transparent; padding: 7px 10px; font-size: 13px; }
.sidebar-foot .side-stat:hover { color: var(--side-title); background: var(--side-hover); border-color: transparent; }
.stat-ico { width: 13px; height: 13px; flex: 0 0 auto; }
.ico-stroke {
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}

.main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.boot-error {
  margin: 40px auto; max-width: 480px;
  background: var(--panel); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 22px 26px; box-shadow: var(--shadow-1);
}
.boot-error .err { color: var(--seal-text); word-break: break-all; }
.boot-error .hint { color: var(--text-2); font-size: 13px; }

/* ============================================================
   窄屏 / 移动端（≤820px，与 ChatPanel 等组件断点一致）
   侧栏抽屉化：overlay 滑入 + mask 点击关闭，纯 transform 动画
   ============================================================ */
@media (max-width: 820px) {
  .layout { flex-direction: column; }

  /* 窄屏由顶栏汉堡打开抽屉，折叠态不显示额外展开按钮 */
  .sidebar-expand { display: none; }

  /* 顶栏：汉堡 + 品牌 */
  .mobile-bar {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 8px;
    padding: 5px 10px 5px 6px;
    background: var(--side-bg);
    color: var(--side-title);
    border-bottom: 1px solid var(--side-border);
    padding-top: max(5px, env(safe-area-inset-top));
  }
  .burger {
    width: 40px;
    height: 40px;
    padding: 0;
    display: grid;
    place-items: center;
    background: transparent;
    border-color: transparent;
    color: var(--side-fg);
    border-radius: 10px;
  }
  .burger:hover { color: var(--side-title); background: var(--side-hover); border-color: transparent; }
  .burger svg { width: 20px; height: 20px; }
  .mb-line { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
  .mb-logo { width: 26px; height: 26px; object-fit: contain; }
  .mb-title { font-size: 16px; letter-spacing: 0.08em; }

  /* 侧栏抽屉：固定定位滑入，z-index 低于各弹窗（80+） */
  .sidebar {
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    z-index: 79;
    width: min(280px, 84vw);
    padding-top: max(18px, env(safe-area-inset-top));
    transform: translateX(-102%);
    transition: transform 0.24s var(--ease-out);
    box-shadow: var(--shadow-2);
  }
  .layout.drawer-open .sidebar { transform: none; }
  .drawer-mask {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 78;
    background: var(--modal-mask);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.22s var(--ease-out);
  }
  .drawer-mask.open { opacity: 1; pointer-events: auto; }

  /* 抽屉内触控友好：会话项 / 导航 / 搜索 / 底部按钮 ≥40px 可点高度 */
  .nav button { padding: 10px 12px; }
  .side-search { padding: 10px; min-height: 40px; }
  .sessions-head { padding: 0 8px; }
  .new-btn { width: 26px; height: 26px; }
  .session { padding: 9px 8px 9px 12px; min-height: 40px; }
  /* 触屏无 hover：重命名 / 删除按钮常显并放大 */
  .s-edit-btn, .s-del { opacity: 1; width: 24px; height: 24px; font-size: 12px; }
  .foot-actions > button { min-height: 40px; }

  .main { min-height: 0; }
  .boot-error { margin: 16px auto; padding: 16px 18px; max-width: none; width: min(92vw, 480px); }
}
</style>
