<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useSettingsStore } from './stores/settings'
import { useChatStore } from './stores/chat'
import { theme } from './utils/theme'
import ChatPanel from './components/ChatPanel.vue'
import KbPanel from './components/KbPanel.vue'
import SkillsPanel from './components/SkillsPanel.vue'
import McpPanel from './components/McpPanel.vue'
import SettingsModal from './components/SettingsModal.vue'
import ToastHost from './components/ToastHost.vue'
import ArtifactCanvas from './components/ArtifactCanvas.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import GlobalConfirm from './components/GlobalConfirm.vue'

const settings = useSettingsStore()
const chat = useChatStore()
const tab = ref<'chat' | 'kb' | 'skills' | 'mcp'>('chat')
const pendingSession = ref<string | null>(null)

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
</script>

<template>
  <div class="layout">
    <aside class="sidebar">
      <div class="brand rise-in">
        <img class="logo" :src="logoSrc()" alt="天灵" />
        <div>
          <div class="brand-sub">牛马智驾</div>
        </div>
      </div>

      <nav class="nav rise-in" style="animation-delay: 40ms">
        <button :class="{ active: tab === 'chat' }" @click="tab = 'chat'">对话</button>
        <button :class="{ active: tab === 'kb' }" @click="tab = 'kb'">知识库</button>
        <button :class="{ active: tab === 'skills' }" @click="tab = 'skills'">技能</button>
        <button :class="{ active: tab === 'mcp' }" @click="tab = 'mcp'">MCP</button>
      </nav>

      <div class="sessions rise-in" style="animation-delay: 80ms">
        <div class="sessions-head">
          <span>会话</span>
          <button class="new-btn" title="新建会话" @click="chat.createSession()">＋</button>
        </div>
        <div class="session-list">
          <div
            v-for="s in chat.sessions"
            :key="s.id"
            :class="['session', { active: s.id === chat.activeId }]"
            @click="chat.switchSession(s.id)"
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
          <span v-if="settings.ready" class="badge jade">内核就绪</span>
          <span v-else-if="settings.bootError" class="badge danger">内核加载失败</span>
          <span v-else class="badge">内核启动中…</span>
        </div>
        <button class="ghost side-setting" @click="settings.settingsOpen = true">⚙ 设置</button>
      </div>
    </aside>

    <main class="main">
      <div v-if="settings.bootError" class="boot-error rise-in">
        <p><b>智能体内核加载失败</b></p>
        <p class="err">{{ settings.bootError }}</p>
        <p class="hint">请先运行 start.bat / start.sh 完成 WASM 编译，再重新打开。</p>
      </div>
      <ChatPanel v-show="tab === 'chat'" />
      <KbPanel v-show="tab === 'kb'" />
      <SkillsPanel v-show="tab === 'skills'" />
      <McpPanel v-show="tab === 'mcp'" />
    </main>

    <SettingsModal v-if="settings.settingsOpen" />
    <ArtifactCanvas />
    <ToastHost />
    <GlobalConfirm />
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

/* 墨色书脊：两种主题固定墨底，朱砂做活动印记 */
.sidebar {
  width: 232px;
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

.nav { display: flex; flex-direction: column; gap: 2px; }
.nav button {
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

.sidebar-foot { display: flex; gap: 8px; }
.sidebar-foot .status { display: flex; align-items: center; flex: 1; min-width: 0; }
.sidebar-foot .side-setting { color: var(--side-muted); border-color: transparent; text-align: left; padding: 7px 10px; }
.sidebar-foot .side-setting:hover { color: var(--side-title); background: var(--side-hover); border-color: transparent; }

.main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.boot-error {
  margin: 40px auto; max-width: 480px;
  background: var(--panel); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 22px 26px; box-shadow: var(--shadow-1);
}
.boot-error .err { color: var(--seal-text); word-break: break-all; }
.boot-error .hint { color: var(--text-2); font-size: 13px; }
</style>
