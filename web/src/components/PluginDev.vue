<script setup lang="ts">
/**
 * 插件开发页：对话模式让模型生成插件 manifest（extract 出可安装卡片），管理模式负责
 * 安装/导入/导出/启停/删除内置与已安装插件。
 * 约定：对话消息只存在于组件本地 ref，不写入会话存储；插件清单本身由 plugins store 持久化。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { api, type ChatMessage } from '../api/tianling'
import { extractPluginCandidates, type PluginCandidate } from '../plugins/extract'
import { manifestSummary } from '../plugins/validate'
import { builtinPlugins, usePluginStore } from '../stores/plugins'
import type { PluginEntry, PluginManifest } from '../plugins/types'
import { useToastStore } from '../stores/toast'
import { renderMarkdown } from '../utils/md'
import { downloadBlob } from '../utils/export'
import PluginIcon from './plugin/PluginIcon.vue'
import ConfirmDialog from './ConfirmDialog.vue'

const plugins = usePluginStore()
const toast = useToastStore()

type View = 'chat' | 'manage'

interface DevMessage {
  role: 'user' | 'assistant'
  content: string
  streaming?: boolean
  failed?: boolean
}

const view = ref<View>('chat')
const messages = ref<DevMessage[]>([])
const input = ref('')
const generating = ref(false)
const scroller = ref<HTMLElement | null>(null)
const composerEl = ref<HTMLTextAreaElement | null>(null)

const EXAMPLES = [
  '做一个悬浮窗便签，能一键把内容写入输入框',
  '在输入框工具栏加一个周报模板按钮',
  '做一个知识库速查悬浮面板',
]

/** 本轮生成是否由用户主动停止：停止后保留已生成内容，不标记失败。 */
let stopRequested = false

onMounted(() => {
  void plugins.load()
})
onBeforeUnmount(() => {
  if (generating.value) api.stop()
})

function md(content: string): string {
  return renderMarkdown(content, { codeTools: false })
}

/** 流式光标以静态 HTML 追加在渲染结果后，避免额外布局节点。 */
const CURSOR = '<span class="cursor">▍</span>'

function scrollToBottom() {
  nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

watch(
  () => messages.value.map((m) => m.content).join(''),
  () => scrollToBottom(),
)

function useExample(text: string) {
  input.value = text
  composerEl.value?.focus()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void send()
  }
}

/** 发送一轮插件开发对话（mode: 'plugin'）；流式内容追加到 reactive 占位消息，结束后可提取安装卡片。 */
async function send() {
  const text = input.value.trim()
  if (!text || generating.value) return
  const history: ChatMessage[] = messages.value
    .filter((m) => m.content.trim())
    .map((m) => ({ role: m.role, content: m.content }))

  input.value = ''
  messages.value.push({ role: 'user', content: text })
  // 必须是 reactive 对象：后续按 chunk 追加内容才能触发流式更新
  const reply = reactive<DevMessage>({ role: 'assistant', content: '', streaming: true })
  messages.value.push(reply)
  generating.value = true
  stopRequested = false
  scrollToBottom()

  try {
    const out = await api.chat(
      text,
      history,
      (chunk) => {
        reply.content += chunk
      },
      { mode: 'plugin' },
    )
    if (out.result) reply.content = out.result.answer || reply.content
    if (out.error) {
      reply.failed = true
      toast.error(out.error)
    }
  } catch (e) {
    if (stopRequested) {
      toast.info('已停止生成')
    } else {
      reply.failed = true
      reply.content = reply.content || String((e as Error).message || e)
      toast.error((e as Error).message || String(e))
    }
  } finally {
    reply.streaming = false
    generating.value = false
    stopRequested = false
  }
}

/** 主动停止生成：标记 stopRequested 以保留已生成内容，不按失败处理。 */
function stop() {
  if (!generating.value) return
  stopRequested = true
  api.stop()
}

function clearChat() {
  if (generating.value) return
  messages.value = []
  input.value = ''
}

/* ---- 安装卡片 ---- */
function candidatesOf(content: string): PluginCandidate[] {
  return extractPluginCandidates(content)
}

function isInstalled(id?: string): boolean {
  return !!id && plugins.items.some((e) => e.manifest.id === id)
}

async function installCandidate(c: PluginCandidate) {
  if (!c.manifest || isInstalled(c.manifest.id)) return
  try {
    const m = await plugins.install(c.manifest)
    toast.success(`已安装「${m.name}」并启用`)
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

/* ---- 插件管理 ---- */
const pasteText = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
const pendingDelete = ref<PluginEntry | null>(null)

const stats = computed(() => `${plugins.items.length} 个插件 · ${plugins.enabledItems.length} 个已启用`)

const templates = computed(() =>
  builtinPlugins().filter((m) => !plugins.items.some((e) => e.manifest.id === m.id)),
)

async function installPasted() {
  const raw = pasteText.value.trim()
  if (!raw) {
    toast.error('请先粘贴插件 JSON')
    return
  }
  try {
    const m = await plugins.install(raw)
    pasteText.value = ''
    toast.success(`已安装「${m.name}」并启用`)
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

/** 选择本地 JSON 文件并安装；读取后清空 input.value，允许重复选择同一文件。 */
function onPickFile(e: Event) {
  const el = e.target as HTMLInputElement
  const f = el.files?.[0]
  el.value = '' // 允许重复选择同一文件
  if (!f) return
  const reader = new FileReader()
  reader.onload = async () => {
    try {
      const m = await plugins.install(String(reader.result ?? ''))
      toast.success(`已安装「${m.name}」并启用`)
    } catch (err) {
      toast.error((err as Error).message || String(err))
    }
  }
  reader.onerror = () => toast.error('读取文件失败，请重试')
  reader.readAsText(f)
}

/** 把插件 manifest 导出为 JSON 文件；文件名中的非法字符替换为下划线。 */
function exportPlugin(id: string) {
  try {
    const data = plugins.export(id)
    const entry = plugins.items.find((e) => e.manifest.id === id)
    const name = (entry?.manifest.name || id).replace(/[\\/:*?"<>|]/g, '_')
    downloadBlob(`${name}.json`, new Blob([data], { type: 'application/json' }))
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

const deleteMessage = () => `确定删除插件「${pendingDelete.value?.manifest.name ?? ''}」？删除后不可恢复。`

function confirmDelete() {
  if (pendingDelete.value) {
    plugins.remove(pendingDelete.value.manifest.id)
    toast.success('插件已删除')
  }
  pendingDelete.value = null
}

async function addTemplate(m: PluginManifest) {
  try {
    const installed = await plugins.install(m)
    toast.success(`已添加「${installed.name}」并启用`)
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}
</script>

<template>
  <section class="page">
    <header class="head">
      <div>
        <h2 class="display">插件开发</h2>
      </div>
      <div class="head-actions">
        <button v-if="view === 'chat'" class="ghost" :disabled="generating || !messages.length" @click="clearChat">
          清空对话
        </button>
        <button class="ghost manage-btn" @click="view = view === 'chat' ? 'manage' : 'chat'">
          {{ view === 'chat' ? '插件管理' : '返回对话' }}
        </button>
      </div>
    </header>

    <!-- A. 对话开发 -->
    <div v-if="view === 'chat'" class="dev-body">
      <div ref="scroller" class="chat-scroll">
        <div v-if="!messages.length" class="chat-empty">
          <div class="empty-ico"><PluginIcon name="wand" :size="26" /></div>
          <h3 class="display">说说你想要什么插件</h3>
          <p class="sub">
            描述使用场景和交互方式，例如出现在哪里、点按钮后做什么；助手会生成可直接安装的插件清单。
          </p>
          <div class="examples">
            <button v-for="ex in EXAMPLES" :key="ex" class="chip" @click="useExample(ex)">{{ ex }}</button>
          </div>
        </div>

        <div v-else class="msgs">
          <div v-for="(m, i) in messages" :key="i" :class="['msg', m.role]">
            <div class="role">{{ m.role === 'user' ? '你' : '插件助手' }}</div>
            <div v-if="m.role === 'user'" class="bubble user-text">{{ m.content }}</div>
            <div
              v-else
              class="bubble md-body"
              v-html="md(m.content) + (m.streaming ? CURSOR : '')"
            />
            <div v-if="m.failed" class="failed">生成失败，可稍后重试</div>

            <div v-if="m.role === 'assistant' && !m.streaming && m.content" class="cands">
              <div v-for="(c, ci) in candidatesOf(m.content)" :key="ci" class="cand">
                <template v-if="c.manifest">
                  <div class="cand-head">
                    <span class="cand-ico"><PluginIcon :name="c.manifest.icon" :size="18" /></span>
                    <div class="cand-title">
                      <strong>{{ c.manifest.name }}</strong>
                      <span class="ver">v{{ c.manifest.version }}</span>
                    </div>
                    <span class="badge jade tiny">可安装</span>
                  </div>
                  <p class="cand-desc">{{ c.manifest.description }}</p>
                  <p class="cand-sum">{{ manifestSummary(c.manifest) }}</p>
                  <div class="perms">
                    <span v-for="p in c.manifest.permissions" :key="p" class="perm">{{ p }}</span>
                    <span v-if="!c.manifest.permissions.length" class="perm muted">无需权限</span>
                  </div>
                  <div class="cand-foot">
                    <button
                      class="primary"
                      :disabled="isInstalled(c.manifest.id)"
                      @click="installCandidate(c)"
                    >
                      {{ isInstalled(c.manifest.id) ? '已安装' : '安装并启用' }}
                    </button>
                  </div>
                </template>
                <details v-else class="cand-err">
                  <summary>解析失败：{{ c.error }}</summary>
                  <pre class="raw">{{ c.raw }}</pre>
                </details>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="composer">
        <textarea
          ref="composerEl"
          v-model="input"
          rows="3"
          spellcheck="false"
          placeholder="描述你想要的插件，例如：做一个悬浮窗便签，能一键把内容写入输入框…"
          @keydown="onKeydown"
        />
        <div class="composer-foot">
          <span class="hint">Enter 发送 · Shift+Enter 换行</span>
          <span class="flex1" />
          <button v-if="generating" class="ghost stop" @click="stop">停止</button>
          <button v-else class="primary" :disabled="!input.trim()" @click="send">发送</button>
        </div>
      </div>
    </div>

    <!-- B. 插件管理 -->
    <div v-else class="content">
      <div class="manage-top">
        <h3 class="display">已安装插件</h3>
        <span class="badge jade">{{ stats }}</span>
      </div>

      <div v-if="plugins.items.length" class="grid">
        <article v-for="e in plugins.items" :key="e.manifest.id" :class="['card', { off: !e.enabled }]">
          <span class="ico"><PluginIcon :name="e.manifest.icon" :size="18" /></span>
          <div class="body">
            <div class="card-top">
              <h3>{{ e.manifest.name }}</h3>
              <span class="badge tiny">v{{ e.manifest.version }}</span>
              <span v-if="e.builtin" class="badge tiny warn">内置</span>
            </div>
            <p>{{ e.manifest.description }}</p>
            <div class="card-sum">{{ manifestSummary(e.manifest) }}</div>
            <div class="perms">
              <span v-for="p in e.manifest.permissions" :key="p" class="perm">{{ p }}</span>
              <span v-if="!e.manifest.permissions.length" class="perm muted">无需权限</span>
            </div>
            <div class="card-foot">
              <button
                :class="['switch', { on: e.enabled }]"
                role="switch"
                :aria-checked="e.enabled"
                :title="e.enabled ? '停用' : '启用'"
                @click="plugins.toggle(e.manifest.id)"
              >
                <span class="knob" />
              </button>
              <span class="state">{{ e.enabled ? '已启用' : '已停用' }}</span>
              <span class="flex1" />
              <button class="mini" title="导出为 JSON 文件" @click="exportPlugin(e.manifest.id)">导出</button>
              <button class="mini del" title="删除插件" @click="pendingDelete = e">删除</button>
            </div>
          </div>
        </article>
      </div>
      <p v-else class="empty">还没有安装任何插件：在对话里生成，或从下方粘贴 / 导入 / 内置模板添加。</p>

      <div class="section-head">
        <div>
          <h3 class="display">安装插件</h3>
          <p class="sub">粘贴插件 JSON，或选择本地 .json 文件；安装后默认启用。</p>
        </div>
      </div>
      <div class="install-box">
        <textarea
          v-model="pasteText"
          class="install-area"
          rows="6"
          spellcheck="false"
          placeholder='{"id":"demo.plugin","name":"演示插件","version":"1.0.0","description":"…","permissions":[],"contributes":{"composerActions":[…]}}'
        />
        <div class="install-foot">
          <input
            ref="fileInput"
            type="file"
            accept=".json,application/json"
            class="file-hidden"
            @change="onPickFile"
          />
          <button class="ghost" @click="fileInput?.click()">从文件导入</button>
          <span class="flex1" />
          <button class="primary" :disabled="!pasteText.trim()" @click="installPasted">安装</button>
        </div>
      </div>

      <template v-if="templates.length">
        <div class="section-head tight">
          <div>
            <h3 class="display">内置模板</h3>
            <p class="sub">尚未安装的内置插件模板，一键添加并启用。</p>
          </div>
        </div>
        <div class="grid">
          <article v-for="t in templates" :key="t.id" class="card tpl">
            <span class="ico tpl-ico"><PluginIcon :name="t.icon" :size="18" /></span>
            <div class="body">
              <h3>{{ t.name }}</h3>
              <p>{{ t.description }}</p>
              <div class="card-sum">{{ manifestSummary(t) }}</div>
              <div class="perms">
                <span v-for="p in t.permissions" :key="p" class="perm">{{ p }}</span>
                <span v-if="!t.permissions.length" class="perm muted">无需权限</span>
              </div>
              <div class="card-foot">
                <button class="mini add" @click="addTemplate(t)">＋ 添加并启用</button>
              </div>
            </div>
          </article>
        </div>
      </template>
    </div>

    <ConfirmDialog
      :open="!!pendingDelete"
      title="删除插件"
      :message="deleteMessage()"
      @confirm="confirmDelete"
      @cancel="pendingDelete = null"
    />
  </section>
</template>

<style scoped>
.page { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 15px clamp(20px, 4vw, 40px);
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--panel) 72%, transparent);
  backdrop-filter: blur(10px);
}
.head h2 { margin: 0; font-size: 18px; }
.head-actions { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.sub { margin: 4px 0 0; color: var(--text-2); font-size: 12.5px; line-height: 1.6; }
.flex1 { flex: 1; }

/* ---- 对话开发 ---- */
.dev-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.chat-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 20px clamp(20px, 4vw, 40px); }
.chat-empty {
  max-width: 620px;
  margin: clamp(20px, 8vh, 70px) auto 0;
  text-align: center;
}
.empty-ico {
  width: 52px;
  height: 52px;
  margin: 0 auto 14px;
  display: grid;
  place-items: center;
  border-radius: 14px;
  background: linear-gradient(140deg, var(--seal-soft), color-mix(in srgb, var(--seal) 9%, var(--panel)));
  border: 1px solid color-mix(in srgb, var(--seal) 16%, transparent);
  color: var(--seal-text);
}
.chat-empty h3 { margin: 0 0 8px; font-size: 17px; }
.chat-empty .sub { max-width: 480px; margin: 0 auto; }
.examples { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 18px; }
.chip {
  padding: 6px 12px;
  font-size: 12.5px;
  color: var(--text-2);
  border-radius: 999px;
  background: var(--panel);
  border: 1px solid var(--border);
}
.chip:hover { color: var(--seal-text); border-color: color-mix(in srgb, var(--seal) 40%, transparent); background: var(--seal-soft); }

.msgs { max-width: 820px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
.msg { display: flex; flex-direction: column; gap: 6px; }
.msg.user { align-items: flex-end; }
.role { font-size: 11.5px; color: var(--text-2); letter-spacing: 0.06em; }
.bubble {
  max-width: 92%;
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 13.5px;
  line-height: 1.7;
  background: var(--panel);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-1);
}
.msg.user .bubble {
  background: var(--seal-soft);
  border-color: color-mix(in srgb, var(--seal) 16%, transparent);
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}
.msg.assistant .bubble { align-self: flex-start; }
.md-body :deep(.cursor) { color: var(--seal); animation: blink 1s steps(1) infinite; }
@keyframes blink { 50% { opacity: 0; } }
.failed { font-size: 12px; color: var(--seal-text); }

/* Markdown 正文（v-html 内容需要 :deep） */
.md-body { white-space: normal; word-break: break-word; }
.md-body :deep(p) { margin: 6px 0; }
.md-body :deep(h1), .md-body :deep(h2), .md-body :deep(h3) { margin: 10px 0 6px; }
.md-body :deep(ul), .md-body :deep(ol) { padding-left: 20px; margin: 6px 0; }
.md-body :deep(code) { background: var(--panel-2); border-radius: 4px; padding: 1px 5px; font-size: 12.5px; }
.md-body :deep(pre) {
  background: var(--panel-2);
  border-radius: 8px;
  padding: 10px 12px;
  overflow-x: auto;
  font-size: 12px;
  line-height: 1.55;
}
.md-body :deep(pre code) { background: transparent; padding: 0; }
.md-body :deep(table) { border-collapse: collapse; margin: 8px 0; }
.md-body :deep(th), .md-body :deep(td) { border: 1px solid var(--border); padding: 5px 9px; font-size: 12.5px; }

/* ---- 安装卡片 ---- */
.cands { display: flex; flex-direction: column; gap: 10px; max-width: 92%; align-self: flex-start; }
.cand {
  padding: 14px 16px;
  background: var(--panel);
  border: 1px solid color-mix(in srgb, var(--jade) 30%, var(--border));
  border-radius: 12px;
  box-shadow: var(--shadow-1);
}
.cand-head { display: flex; align-items: center; gap: 10px; }
.cand-ico {
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: var(--jade-soft);
  color: var(--jade-text);
}
.cand-title { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 8px; }
.cand-title strong { font-size: 14px; }
.cand-title .ver { font-size: 11.5px; color: var(--text-2); }
.badge.tiny { font-size: 11px; padding: 2px 8px; flex: 0 0 auto; }
.cand-desc { margin: 10px 0 4px; font-size: 12.5px; line-height: 1.65; color: var(--text-2); }
.cand-sum { margin: 0; font-size: 12px; color: var(--text-2); }
.cand-foot { display: flex; justify-content: flex-end; margin-top: 12px; }
.perms { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.perm {
  font-size: 11px;
  line-height: 1;
  padding: 3px 7px;
  border-radius: 5px;
  color: var(--text-2);
  background: var(--panel-2);
  border: 1px solid var(--border);
}
.perm.muted { opacity: 0.7; }
.cand-err {
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--text-2);
}
.cand-err summary { cursor: pointer; color: var(--seal-text); }
.cand-err .raw {
  margin: 10px 0 0;
  max-height: 180px;
  overflow: auto;
  padding: 8px 10px;
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--panel-2);
  border-radius: 6px;
  color: var(--text-2);
}

/* ---- 输入区 ---- */
.composer {
  flex: 0 0 auto;
  padding: 12px clamp(20px, 4vw, 40px) 16px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--panel) 76%, transparent);
  backdrop-filter: blur(10px);
}
.composer textarea {
  width: 100%;
  max-width: 820px;
  margin: 0 auto;
  display: block;
  resize: vertical;
  min-height: 72px;
  line-height: 1.6;
}
.composer-foot {
  max-width: 820px;
  margin: 8px auto 0;
  display: flex;
  align-items: center;
  gap: 10px;
}
.composer-foot .hint { font-size: 11.5px; color: var(--text-2); }
.composer-foot .stop { color: var(--seal-text); }

/* ---- 插件管理 ---- */
.content { flex: 1; min-height: 0; overflow-y: auto; padding-bottom: 24px; }
.manage-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 18px clamp(20px, 4vw, 40px) 0;
}
.manage-top h3 { margin: 0; font-size: 15px; }
.grid {
  padding: 16px clamp(20px, 4vw, 40px);
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 14px;
  align-content: start;
}
.card {
  display: flex;
  gap: 12px;
  padding: 16px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-1);
  transition: border-color 0.15s var(--ease-out), box-shadow 0.15s var(--ease-out);
}
.card:hover { border-color: var(--border-strong); box-shadow: var(--shadow-2); }
.card.off { opacity: 0.72; }
.ico {
  width: 40px;
  height: 40px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: linear-gradient(140deg, var(--seal-soft), color-mix(in srgb, var(--seal) 9%, var(--panel)));
  border: 1px solid color-mix(in srgb, var(--seal) 16%, transparent);
  color: var(--seal-text);
}
.ico.tpl-ico {
  background: var(--panel-2);
  border-color: var(--border);
  color: var(--text-2);
}
.body { min-width: 0; flex: 1; }
.body h3 { margin: 2px 0 6px; font-size: 14px; color: var(--text); }
.body p { margin: 0; font-size: 12.5px; line-height: 1.65; color: var(--text-2); }
.card-top { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.card-top h3 { margin: 2px 0 6px; }
.card-sum { margin-top: 6px; font-size: 12px; color: var(--text-2); }
.card-foot { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.card-foot .state { font-size: 11.5px; color: var(--text-2); }
button.mini { padding: 3px 9px; font-size: 12px; border-radius: 7px; color: var(--text-2); }
button.mini:hover { color: var(--text); }
button.mini.del:hover { color: var(--seal-text); border-color: var(--seal); background: var(--seal-soft); }
button.mini.add { color: var(--jade-text); border-color: color-mix(in srgb, var(--jade) 35%, transparent); }
button.mini.add:hover { background: var(--jade-soft); border-color: var(--jade); }
.empty {
  margin: 16px clamp(20px, 4vw, 40px) 0;
  padding: 18px;
  border: 1px dashed var(--border-strong);
  border-radius: 14px;
  color: var(--text-2);
  font-size: 12.5px;
}

/* ---- 启停开关 ---- */
.switch {
  position: relative;
  width: 34px;
  height: 20px;
  flex: 0 0 auto;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: var(--border-strong);
  transition: background 0.15s var(--ease-out);
}
.switch:hover { border: none; }
.switch .knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--panel);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transition: left 0.15s var(--ease-out);
}
.switch.on { background: var(--jade); }
.switch.on .knob { left: 16px; }

/* ---- 安装区 ---- */
.section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px clamp(20px, 4vw, 40px) 0;
  border-top: 1px solid var(--border);
  margin-top: 6px;
}
.section-head.tight { margin-top: 10px; }
.section-head h3 { margin: 0; font-size: 15px; }
.section-head .sub { margin-top: 3px; }
.install-box {
  margin: 14px clamp(20px, 4vw, 40px) 0;
  padding: 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow-1);
}
.install-area {
  width: 100%;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  resize: vertical;
}
.install-foot { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.file-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 820px) {
  .head { flex-wrap: wrap; }
  .chat-scroll { padding: 16px; }
  .composer { padding: 10px 14px 14px; }
  .bubble, .cands { max-width: 100%; }
  .grid { grid-template-columns: 1fr; }
  .card-foot { flex-wrap: wrap; }
  .switch { width: 44px; height: 26px; }
  .switch .knob { width: 20px; height: 20px; top: 3px; }
  .switch.on .knob { left: 21px; }
  .mini, .composer-foot button { min-height: 36px; }
}
</style>
