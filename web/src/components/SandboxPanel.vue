<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, type SandboxEntry } from '../api/tianling'
import { buildSandboxTree, flattenTree, joinSandboxPath, type SandboxNode } from '../utils/sandboxTree'
import { formatBytes } from '../utils/format'
import { downloadBlob } from '../utils/export'
import { isMarkdownPath } from '../utils/md'
import { useSettingsStore } from '../stores/settings'
import { useToastStore } from '../stores/toast'
import ConfirmDialog from './ConfirmDialog.vue'
import MarkdownView from './MarkdownView.vue'

/**
 * 独立沙箱文件浏览器页面：把内核返回的扁平条目构建成树，支持折叠/查看/编辑保存/新建/下载/删除。
 * 删除前先弹 ConfirmDialog 二次确认，删除目录会连同子项一起移除。
 * 与 ChatPanel 内的 fileView 弹窗相互独立、不复用状态：本页面向全局沙箱目录，
 * 后者是从某条回复的产物列表点开的单文件查看器。
 */

const props = defineProps<{ active?: boolean }>()
const settings = useSettingsStore()
const toast = useToastStore()

const ROOT = '/'
const loading = ref(false)
const loadError = ref('')
const entries = ref<SandboxEntry[]>([])
/** 已折叠的目录（绝对路径集合），默认全部展开 */
const collapsed = ref<Set<string>>(new Set())

const tree = computed(() => buildSandboxTree(ROOT, entries.value))
const allFiles = computed(() => flattenTree(tree.value).filter((n) => !n.isDir))
const totalSize = computed(() => allFiles.value.reduce((sum, n) => sum + n.size, 0))
const isEmpty = computed(() => !loading.value && !loadError.value && tree.value.length === 0)

async function refresh() {
  loading.value = true
  loadError.value = ''
  try {
    const r = await api.sandboxList(ROOT)
    if (r.error) {
      loadError.value = r.error
      entries.value = []
      return
    }
    entries.value = r.entries || []
  } catch (e) {
    loadError.value = (e as Error).message || String(e)
    entries.value = []
  } finally {
    loading.value = false
  }
}

// 内核就绪后首次载入；切到「文件」页时再刷新一次，避免停留在旧快照
watch(
  () => settings.ready,
  (v) => {
    if (v) void refresh()
  },
  { immediate: true },
)
watch(
  () => props.active,
  (v) => {
    if (v && settings.ready) void refresh()
  },
)

/* ---- 树行扁平化渲染：折叠的目录跳过其子树 ---- */
interface TreeRow {
  node: SandboxNode
  depth: number
}
const rows = computed<TreeRow[]>(() => {
  const out: TreeRow[] = []
  const walk = (nodes: SandboxNode[], depth: number) => {
    for (const n of nodes) {
      out.push({ node: n, depth })
      if (n.isDir && !collapsed.value.has(n.path)) walk(n.children, depth + 1)
    }
  }
  walk(tree.value, 0)
  return out
})

function toggleDir(n: SandboxNode) {
  const next = new Set(collapsed.value)
  if (next.has(n.path)) next.delete(n.path)
  else next.add(n.path)
  collapsed.value = next
}

/** 目录下的文件总数（递归） */
function fileCount(n: SandboxNode): number {
  let count = 0
  for (const c of n.children) count += c.isDir ? fileCount(c) : 1
  return count
}

/** Lucide 风格线性图标：返回内联 SVG 字符串 */
function svg(paths: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
}
const ICON_FOLDER =
  '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'
const ICON_FILE =
  '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/>'

/* ---- 查看 / 编辑保存 / 下载 ---- */
const viewer = ref<{ path: string; content: string } | null>(null)
const editing = ref(false)
const draft = ref('')
const saving = ref(false)

async function openFile(path: string) {
  try {
    const r = await api.sandboxRead(path)
    if (r.error) {
      toast.error(r.error)
      return
    }
    viewer.value = { path, content: r.content ?? '' }
    editing.value = false
    draft.value = ''
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

function startEdit() {
  if (!viewer.value) return
  draft.value = viewer.value.content
  editing.value = true
}

function cancelEdit() {
  editing.value = false
  draft.value = ''
}

function closeViewer() {
  viewer.value = null
  editing.value = false
  draft.value = ''
}

async function save() {
  if (!viewer.value || saving.value) return
  saving.value = true
  try {
    const r = await api.sandboxWrite(viewer.value.path, draft.value)
    if (!r.ok || r.error) {
      toast.error(r.error || '保存失败')
      return
    }
    viewer.value = { ...viewer.value, content: draft.value }
    editing.value = false
    toast.success('已保存')
    await refresh()
  } catch (e) {
    toast.error((e as Error).message || String(e))
  } finally {
    saving.value = false
  }
}

async function downloadPath(path: string) {
  try {
    const r = await api.sandboxRead(path)
    if (r.error) {
      toast.error(r.error)
      return
    }
    const name = path.split('/').pop() || 'download.txt'
    downloadBlob(name, new Blob([r.content ?? ''], { type: 'text/plain;charset=utf-8' }))
    toast.success(`已下载 ${name}`)
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

/* ---- 新建文件 ---- */
const newOpen = ref(false)
const newPath = ref('')
const creating = ref(false)

/** 输入相对路径（如 notes/today.md）；未写扩展名时默认补 .md */
const newAbsPath = computed(() => {
  const rel = newPath.value.trim().replace(/^\/+/, '')
  if (!rel) return ''
  if (rel.endsWith('/')) return joinSandboxPath(ROOT, rel)
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  return joinSandboxPath(ROOT, base.includes('.') ? rel : rel + '.md')
})

function openNew() {
  newOpen.value = true
  newPath.value = ''
}

function cancelNew() {
  newOpen.value = false
  newPath.value = ''
}

function pathExists(abs: string): boolean {
  return flattenTree(tree.value).some((n) => n.path === abs)
}

async function createFile() {
  const rel = newPath.value.trim().replace(/^\/+/, '')
  if (!rel || rel.endsWith('/')) {
    toast.error('请输入文件路径，如 notes/today.md')
    return
  }
  const abs = newAbsPath.value
  if (pathExists(abs)) {
    toast.error(`${abs} 已存在`)
    return
  }
  creating.value = true
  try {
    const r = await api.sandboxWrite(abs, '')
    if (!r.ok || r.error) {
      toast.error(r.error || '创建失败')
      return
    }
    toast.success(`已创建 ${abs}`)
    newOpen.value = false
    newPath.value = ''
    await refresh()
    viewer.value = { path: abs, content: '' }
    draft.value = ''
    editing.value = true
  } catch (e) {
    toast.error((e as Error).message || String(e))
  } finally {
    creating.value = false
  }
}

/* ---- 删除（前端确认后调内核） ---- */
const pendingDelete = ref<SandboxNode | null>(null)

async function confirmDelete() {
  const n = pendingDelete.value
  pendingDelete.value = null
  if (!n) return
  try {
    const r = await api.sandboxRemove(n.path)
    if (!r.ok || r.error) {
      toast.error(r.error || '删除失败')
      return
    }
    toast.success(`已删除 ${n.path}`)
    if (viewer.value && (viewer.value.path === n.path || viewer.value.path.startsWith(n.path + '/'))) closeViewer()
    await refresh()
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}
</script>

<template>
  <section class="page">
    <header class="head">
      <div class="head-main">
        <h2 class="display">沙箱文件</h2>
      </div>
      <div class="head-acts">
        <span class="badge jade">{{ allFiles.length }} 个文件 · {{ formatBytes(totalSize) }}</span>
        <button class="primary" type="button" :disabled="!settings.ready" @click="openNew">新建文件</button>
        <button class="ghost" type="button" :disabled="!settings.ready || loading" @click="refresh">刷新</button>
      </div>
    </header>

    <form v-if="newOpen" class="new-bar" @submit.prevent="createFile">
      <span class="new-cap">新文件路径</span>
      <input
        v-model="newPath"
        class="new-input"
        placeholder="例如 notes/today.md（未写扩展名时默认 .md）"
        autofocus
        @keydown.esc="cancelNew"
      />
      <code v-if="newAbsPath" class="new-abs" :title="newAbsPath">{{ newAbsPath }}</code>
      <button class="ghost" type="button" @click="cancelNew">取消</button>
      <button class="primary" type="submit" :disabled="creating || !newPath.trim()">创建</button>
    </form>

    <div class="content">
      <div v-if="loading && !entries.length" class="state">加载中…</div>
      <div v-else-if="loadError" class="state error">{{ loadError }}</div>
      <div v-else-if="isEmpty" class="state empty">
        <span class="empty-ico" v-html="svg(ICON_FOLDER)" />
        <p>沙箱还是空的</p>
        <p class="empty-sub">编排任务在沙箱生成的文件会出现在这里，也可以手动新建。</p>
      </div>
      <div v-else class="tree">
        <div
          v-for="row in rows"
          :key="row.node.path"
          class="row"
          :class="{ dir: row.node.isDir }"
          :style="{ paddingLeft: 10 + row.depth * 18 + 'px' }"
          :title="row.node.path"
          @click="row.node.isDir ? toggleDir(row.node) : openFile(row.node.path)"
        >
          <span class="caret" :class="{ open: row.node.isDir && !collapsed.has(row.node.path) }">
            {{ row.node.isDir ? (collapsed.has(row.node.path) ? '▸' : '▾') : '' }}
          </span>
          <span class="ico" v-html="svg(row.node.isDir ? ICON_FOLDER : ICON_FILE)" />
          <span class="name" :class="{ link: !row.node.isDir }">{{ row.node.name }}</span>
          <span v-if="row.node.isDir" class="meta">{{ fileCount(row.node) }} 个文件</span>
          <span v-else class="meta mono">{{ formatBytes(row.node.size) }}</span>
          <span class="acts">
            <template v-if="!row.node.isDir">
              <button class="act" type="button" @click.stop="openFile(row.node.path)">查看</button>
              <button class="act" type="button" @click.stop="downloadPath(row.node.path)">下载</button>
            </template>
            <button class="act del" type="button" @click.stop="pendingDelete = row.node">删除</button>
          </span>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="viewer" class="sv-mask" @click.self="closeViewer">
        <div class="sv" role="dialog" aria-modal="true" aria-label="查看沙箱文件">
          <header class="sv-head">
            <span class="sv-path" :title="viewer.path">{{ viewer.path }}</span>
            <span class="sv-acts">
              <template v-if="editing">
                <button class="ghost" type="button" :disabled="saving" @click="save">保存</button>
                <button class="ghost" type="button" :disabled="saving" @click="cancelEdit">取消</button>
              </template>
              <button v-else class="ghost" type="button" @click="startEdit">编辑</button>
              <button class="ghost" type="button" @click="downloadPath(viewer.path)">下载</button>
              <button class="ghost" type="button" @click="closeViewer">关闭</button>
            </span>
          </header>
          <textarea
            v-if="editing"
            v-model="draft"
            class="sv-editor"
            spellcheck="false"
            aria-label="编辑文件内容"
          ></textarea>
          <MarkdownView v-else-if="isMarkdownPath(viewer.path)" class="sv-md" :content="viewer.content" />
          <pre v-else class="sv-body">{{ viewer.content }}</pre>
        </div>
      </div>
    </Teleport>

    <ConfirmDialog
      :open="!!pendingDelete"
      title="删除沙箱文件"
      :message="
        pendingDelete?.isDir
          ? `删除目录 ${pendingDelete?.path} 及其全部内容？该操作不可撤销。`
          : `删除 ${pendingDelete?.path}？该操作不可撤销。`
      "
      confirm-text="删除"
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
.head-main { min-width: 0; }
.head h2 { margin: 0; font-size: 18px; }
.sub { margin: 4px 0 0; color: var(--text-2); font-size: 12.5px; line-height: 1.6; }
.head-acts { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; }
.content { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 0 22px; }

/* 新建文件内联输入行 */
.new-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px clamp(20px, 4vw, 40px);
  background: var(--panel-2);
  border-bottom: 1px solid var(--border);
}
.new-cap { flex: none; font-size: 12px; color: var(--text-2); }
.new-input { flex: 1; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
.new-abs {
  flex: none;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--seal-text);
}
.new-bar .primary, .new-bar .ghost { flex: none; font-size: 12px; }

/* 状态与空态 */
.state {
  padding: 44px 24px;
  text-align: center;
  color: var(--text-2);
  font-size: 13px;
  line-height: 1.7;
}
.state.error { color: var(--seal-text); }
.state p { margin: 4px 0; }
.empty-ico { display: inline-grid; place-items: center; opacity: 0.65; margin-bottom: 8px; }
.empty-ico :deep(svg) { width: 36px; height: 36px; }
.empty-sub { font-size: 12px; }

/* 树形列表 */
.tree { padding: 6px clamp(12px, 3vw, 24px) 12px; }
.row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding-right: 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.15s var(--ease-out);
}
.row:hover { background: var(--panel-2); }
.caret { flex: none; width: 14px; font-size: 10px; text-align: center; color: var(--text-2); }
.caret.open { color: var(--seal-text); }
.ico { flex: none; display: grid; place-items: center; color: var(--text-2); }
.ico :deep(svg) { width: 15px; height: 15px; display: block; }
.row.dir .ico { color: var(--seal-text); }
.name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name.link:hover { color: var(--seal-text); text-decoration: underline; text-underline-offset: 2px; }
.meta { flex: none; font-size: 11.5px; color: var(--text-2); }
.meta.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.acts { flex: none; display: flex; gap: 4px; }
button.act {
  padding: 3px 9px;
  font-size: 11.5px;
  border-radius: 7px;
  border-color: transparent;
  background: transparent;
  color: var(--text-2);
}
button.act:hover { color: var(--text); border-color: var(--border); }
button.act.del:hover { color: var(--seal-text); border-color: var(--seal); background: var(--seal-soft); }

/* 查看 / 编辑弹窗 */
.sv-mask {
  position: fixed;
  inset: 0;
  z-index: 85;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
}
.sv {
  width: min(760px, calc(100vw - 48px));
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  overflow: hidden;
}
.sv-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.sv-path {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sv-acts { flex: 0 0 auto; display: flex; gap: 6px; }
.sv-body {
  max-height: 60vh;
  overflow: auto;
  margin: 0;
  padding: 14px 16px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre;
  color: var(--text);
  -webkit-overflow-scrolling: touch;
}
.sv-md {
  max-height: 60vh;
  overflow: auto;
  padding: 14px 18px;
  -webkit-overflow-scrolling: touch;
}
.sv-editor {
  width: 100%;
  min-height: 40vh;
  max-height: 60vh;
  resize: vertical;
  border: none;
  border-radius: 0;
  outline: none;
  background: var(--panel);
  color: var(--text);
  padding: 14px 16px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.7;
  overflow: auto;
}
.sv-editor:focus { box-shadow: none; }

/* 窄屏（≤820px）：弹窗 min(92vw, 原宽)，按钮 ≥36px，列表行可换行 */
@media (max-width: 820px) {
  .head { flex-wrap: wrap; }
  .head-acts { width: 100%; flex-wrap: wrap; }
  .head-acts button { min-height: 36px; }
  .new-bar { flex-wrap: wrap; }
  .new-abs { display: none; }
  .new-bar .primary, .new-bar .ghost { min-height: 38px; }
  .row { flex-wrap: wrap; min-height: 44px; }
  .acts { width: 100%; justify-content: flex-end; padding-bottom: 4px; }
  button.act { min-height: 36px; padding: 6px 12px; }
  .sv { width: min(92vw, 760px); }
  .sv-head { flex-wrap: wrap; padding: 10px 12px; }
  .sv-acts button { min-height: 36px; }
  .sv-body, .sv-editor { max-height: 56vh; }
}
</style>
