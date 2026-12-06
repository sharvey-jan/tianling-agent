<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useChatStore } from '../stores/chat'
import { useSettingsStore } from '../stores/settings'
import { matchSessions, searchMessages } from '../utils/search'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; navigate: [tab: 'chat' | 'kb' | 'skills' | 'mcp'] }>()

const chat = useChatStore()
const settings = useSettingsStore()

const query = ref('')
const active = ref(0)
const inputEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)

/** 面板里的一行：命令 / 会话 / 消息命中，统一收敛为可执行动作 */
interface Row {
  key: string
  kind: 'command' | 'session' | 'message'
  title: string
  sub?: string
  run: () => void
}

const rows = computed<Row[]>(() => {
  const q = query.value.trim()
  const ql = q.toLowerCase()

  // 命令：无输入时全部展示，有输入时按名称前缀/包含过滤
  const commands: Row[] = [
    {
      key: 'cmd-new',
      kind: 'command',
      title: '新建会话',
      sub: '开始一段新对话',
      run: () => {
        chat.createSession()
        emit('navigate', 'chat')
      },
    },
    {
      key: 'cmd-mode',
      kind: 'command',
      title: chat.deepMode ? '切换到对话模式' : '切换到工作模式',
      sub: chat.deepMode ? '单轮流式问答' : '规划 → 执行 → 评审的多智能体编排',
      run: () => {
        chat.deepMode = !chat.deepMode
        emit('navigate', 'chat')
      },
    },
    {
      key: 'cmd-settings',
      kind: 'command',
      title: '打开设置',
      sub: '推理通道、生成参数与扩展能力',
      run: () => {
        settings.settingsOpen = true
      },
    },
    { key: 'cmd-kb', kind: 'command', title: '打开知识库', sub: '本地文档检索与问答', run: () => emit('navigate', 'kb') },
    { key: 'cmd-skills', kind: 'command', title: '打开技能页', sub: '技能市场与启停管理', run: () => emit('navigate', 'skills') },
  ].filter((r) => !ql || r.title.toLowerCase().includes(ql))

  const sessRows: Row[] = (q ? matchSessions(chat.sessions, q).slice(0, 6) : []).map((h) => ({
    key: `sess-${h.sessionId}`,
    kind: 'session' as const,
    title: h.sessionTitle,
    sub: '会话',
    run: () => {
      chat.switchSession(h.sessionId)
      emit('navigate', 'chat')
    },
  }))

  const msgRows: Row[] = (q ? searchMessages(chat.sessions, q).slice(0, 20) : []).map((h) => ({
    key: `msg-${h.sessionId}-${h.msgIndex}`,
    kind: 'message' as const,
    title: h.snippet,
    sub: `${h.sessionTitle} · ${h.role === 'user' ? '用户' : '助手'}`,
    run: () => {
      chat.switchSession(h.sessionId)
      emit('navigate', 'chat')
    },
  }))

  return [...commands, ...sessRows, ...msgRows]
})

const cmdCount = computed(() => rows.value.filter((r) => r.kind === 'command').length)
const sessCount = computed(() => rows.value.filter((r) => r.kind === 'session').length)
const msgCount = computed(() => rows.value.filter((r) => r.kind === 'message').length)

/* ---- 命中词高亮：按原文拆段分别转义，避免转义后实体被误命中 ---- */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}
function highlight(text: string): string {
  const q = query.value.trim()
  if (!q) return escapeHtml(text)
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  let out = ''
  let last = 0
  for (const m of text.matchAll(re)) {
    const i = m.index
    out += escapeHtml(text.slice(last, i)) + '<mark>' + escapeHtml(m[0]) + '</mark>'
    last = i + m[0].length
  }
  return out + escapeHtml(text.slice(last))
}

/* ---- 键盘导航与执行 ---- */
function move(d: number) {
  const n = rows.value.length
  if (!n) return
  active.value = (active.value + d + n) % n
}
function runRow(row: Row) {
  row.run()
  emit('close')
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    move(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    move(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const row = rows.value[active.value]
    if (row) runRow(row)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    emit('close')
  }
}

/* ---- 打开时复位并聚焦；查询/选中变化时跟随滚动 ---- */
watch(
  () => props.open,
  (v) => {
    if (v) {
      query.value = ''
      active.value = 0
      void nextTick(() => inputEl.value?.focus())
    }
  },
)
watch(query, () => {
  active.value = 0
})
watch([active, rows], () => {
  active.value = Math.min(active.value, Math.max(0, rows.value.length - 1))
  void nextTick(() => {
    listEl.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  })
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="cp-mask" @click.self="emit('close')">
      <div class="palette" role="dialog" aria-modal="true" aria-label="搜索与命令面板">
        <div class="cp-search">
          <svg class="cp-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2" />
            <path d="M20 20l-3.2-3.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
          <input
            ref="inputEl"
            v-model="query"
            class="cp-input"
            placeholder="搜索消息、会话，或输入命令（如：新建）…"
            @keydown="onKey"
          />
          <span class="cp-esc">Esc</span>
        </div>

        <div ref="listEl" class="cp-list">
          <template v-for="(row, i) in rows" :key="row.key">
            <div v-if="i === 0 && cmdCount" class="cp-label">命令</div>
            <div v-else-if="i === cmdCount && sessCount" class="cp-label">会话</div>
            <div v-else-if="i === cmdCount + sessCount && msgCount" class="cp-label">消息</div>
            <button
              type="button"
              :class="['cp-item', { on: i === active }]"
              :data-active="i === active || undefined"
              @click="runRow(row)"
              @mouseenter="active = i"
            >
              <span class="cp-title" v-html="highlight(row.title)"></span>
              <span v-if="row.sub" class="cp-sub">{{ row.sub }}</span>
            </button>
          </template>
          <div v-if="query.trim() && !rows.length" class="cp-empty">无匹配结果</div>
        </div>

        <div class="cp-foot">
          <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
          <span v-if="msgCount || sessCount">{{ sessCount ? `${sessCount} 会话` : '' }}{{ sessCount && msgCount ? ' · ' : '' }}{{ msgCount ? `${msgCount} 消息` : '' }}</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 居中顶部弹层：高于设置(80)，低于确认框(90)与 Toast(99) */
.cp-mask {
  position: fixed;
  inset: 0;
  z-index: 88;
  background: var(--modal-mask);
  backdrop-filter: blur(3px);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 15vh 20px 20px;
  animation: cp-fade 0.15s var(--ease-out);
}
@keyframes cp-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
.palette {
  width: min(640px, 100%);
  max-height: 60vh;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  overflow: hidden;
  animation: cp-pop 0.16s var(--ease-out);
}
@keyframes cp-pop {
  from { opacity: 0; transform: translateY(8px) scale(0.98); }
  to { opacity: 1; transform: none; }
}

.cp-search {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border);
}
.cp-icon { width: 15px; height: 15px; flex: 0 0 auto; color: var(--text-2); }
.cp-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  font-size: 14px;
  color: var(--text);
  padding: 0;
}
.cp-input:focus { outline: none; box-shadow: none; }
.cp-esc {
  flex: 0 0 auto;
  font-size: 10px;
  padding: 2px 6px;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  color: var(--text-2);
}

.cp-list { flex: 1; min-height: 0; overflow-y: auto; padding: 6px; }
.cp-label {
  padding: 8px 10px 3px;
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--text-2);
}
.cp-item {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: left;
  background: transparent;
  border: none;
  border-radius: 8px;
  padding: 8px 10px;
  color: var(--text);
  cursor: pointer;
}
.cp-item.on { background: var(--seal-soft); }
.cp-item.on .cp-title { color: var(--seal-text); }
.cp-title { font-size: 13px; line-height: 1.55; word-break: break-word; }
.cp-title :deep(mark) {
  background: var(--seal-soft);
  color: var(--seal-text);
  font-weight: 700;
  border-radius: 3px;
  padding: 0 1px;
}
.cp-item.on .cp-title :deep(mark) { background: var(--panel); }
.cp-sub { font-size: 11px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cp-empty { padding: 30px 0; text-align: center; color: var(--text-2); font-size: 13px; }

.cp-foot {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-2);
}

/* 窄屏（≤820px）：顶部贴顶 8vh，列表项加大到 ≥40px 可点高度 */
@media (max-width: 820px) {
  .cp-mask { padding: 8vh 4vw 16px; }
  .palette { width: min(92vw, 640px); max-height: 70vh; }
  .cp-search { padding: 11px 14px; }
  .cp-input { font-size: 16px; } /* 避免聚焦时 iOS 自动放大 */
  .cp-item { padding: 10px 12px; }
  .cp-list { padding: 4px; }
}
</style>
