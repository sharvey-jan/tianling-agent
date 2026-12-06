<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, type ToolInfo } from '../api/tianling'
import { useSettingsStore } from '../stores/settings'
import { useHostStore } from '../stores/host'
import { useSkillPackStore, type SkillPack } from '../stores/skillpacks'
import { useToastStore } from '../stores/toast'
import { downloadBlob } from '../utils/export'
import ConfirmDialog from './ConfirmDialog.vue'

const settings = useSettingsStore()
const packs = useSkillPackStore()
const toast = useToastStore()
const host = useHostStore()

const FALLBACK: ToolInfo[] = [
  { name: 'skill_summarize', kind: 'skill', display: '摘要提炼', description: '对给定文本做结构化摘要，提炼关键结论与数据，适合长文压缩。' },
  { name: 'skill_translate', kind: 'skill', display: '翻译润色', description: '把文本翻译为目标语言，术语准确、语气自然。' },
  { name: 'skill_outline', kind: 'skill', display: '结构大纲', description: '为主题生成层次清晰的 Markdown 大纲，适合写报告或方案前规划。' },
  { name: 'skill_extract', kind: 'skill', display: '信息抽取', description: '从文本中抽取指定字段并输出 JSON，把资料转成结构化数据。' },
]

const skills = ref<ToolInfo[]>([])
const fileTools = ref<ToolInfo[]>([])
const hostTools = ref<ToolInfo[]>([])

const hostStatus = computed(() => {
  if (!host.supported) return '仅桌面客户端可用'
  if (host.mode === 'off') return '已关闭'
  return host.mode === 'ask' ? '需审批' : '完全控制'
})

function load() {
  try {
    const all = api.tools()
    const skillList = all.filter((t) => t.kind === 'skill')
    skills.value = skillList.length ? skillList : FALLBACK
    fileTools.value = all.filter((t) => t.kind === 'file')
    hostTools.value = all.filter((t) => t.kind === 'shell' || t.kind === 'pc')
  } catch {
    skills.value = FALLBACK
    fileTools.value = []
    hostTools.value = []
  }
}

// 内核异步加载：就绪后重新读取技能与文件工具，并载入技能市场数据
watch(
  () => settings.ready,
  () => {
    load()
    void packs.load()
  },
  { immediate: true },
)

// 权限模式变化会增删内核工具，重新读取一次
watch(
  () => host.mode,
  () => load(),
)

/* ---- 技能市场：导入 ---- */
const importOpen = ref(false)
const importText = ref('')
const fileInput = ref<HTMLInputElement | null>(null)

function openImport() {
  importText.value = ''
  importOpen.value = true
}
function onPickFile(e: Event) {
  const el = e.target as HTMLInputElement
  const f = el.files?.[0]
  if (!f) return
  const reader = new FileReader()
  reader.onload = () => {
    importText.value = String(reader.result ?? '')
  }
  reader.readAsText(f)
  el.value = '' // 允许重复选择同一文件
}
function doImport() {
  try {
    const p = packs.importRaw(importText.value)
    importOpen.value = false
    toast.success(`技能包「${p.name}」已导入并启用`)
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

/* ---- 技能市场：导出（非内置技能） ---- */
function exportPack(p: SkillPack) {
  const data = JSON.stringify({ name: p.name, description: p.description, prompt: p.prompt }, null, 2)
  downloadBlob(`${p.name}.json`, new Blob([data], { type: 'application/json' }))
}

/* ---- 技能市场：删除 / 移除 ---- */
const pendingDelete = ref<SkillPack | null>(null)
const deleteTitle = () => (pendingDelete.value?.builtin ? '移除内置技能' : '删除技能包')
const deleteMessage = () =>
  pendingDelete.value?.builtin
    ? `移除内置技能「${pendingDelete.value?.name}」？可随时从内置模板重新添加。`
    : `确定删除技能包「${pendingDelete.value?.name}」？删除后不可恢复。`
function confirmDelete() {
  if (pendingDelete.value) {
    packs.remove(pendingDelete.value.id)
    toast.success(pendingDelete.value.builtin ? '内置技能已移除' : '技能包已删除')
  }
  pendingDelete.value = null
}

function addTemplate(id: string, name: string) {
  packs.addTemplate(id)
  toast.success(`已添加技能「${name}」并启用`)
}

/** Lucide 风格线性图标：返回内联 SVG 字符串 */
function svg(paths: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
}

const ICONS: Record<string, string> = {
  // 摘要提炼：文档正文
  summarize:
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  // 翻译润色：语言
  translate:
    '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
  // 结构大纲：层级列表
  outline:
    '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  // 信息抽取：结构化括号
  extract:
    '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
  // 文案创作：羽毛笔
  copywriting:
    '<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5Z"/><line x1="16" x2="2" y1="8" y2="22"/><line x1="17.5" x2="9" y1="15" y2="15"/>',
  // 理财顾问：趋势线
  finance:
    '<path d="M22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  // 会议纪要：多人
  minutes:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  // 邮件撰写：信封
  email:
    '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  // 方案策划：灯泡
  proposal:
    '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  default:
    '<path d="M12 3v3"/><path d="M12 18v3"/><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z"/>',
}

function icon(name: string): string {
  const key = Object.keys(ICONS).find((k) => k !== 'default' && name.includes(k))
  return svg(key ? ICONS[key] : ICONS.default)
}

// 文件沙箱工具图标
const FILE_ICONS: Record<string, string> = {
  fs_write:
    '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4Z"/>',
  fs_read:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><circle cx="11.5" cy="14.5" r="2.5"/><path d="M13.3 16.3 15 18"/>',
  fs_list:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  fs_mkdir:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6"/><path d="M9 13h6"/>',
  fs_remove:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M9 13h6"/>',
  shell_exec: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  pc_list_dir:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  pc_read_file:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><circle cx="11.5" cy="14.5" r="2.5"/><path d="M13.3 16.3 15 18"/>',
  pc_write_file:
    '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4Z"/>',
  pc_search_files:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><circle cx="11.5" cy="12.5" r="2.5"/><path d="m14 15 2 2"/>',
  default:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
}

function fileIcon(name: string): string {
  return svg(FILE_ICONS[name] ?? FILE_ICONS.default)
}

// 技能包卡片图标：包裹箱（Lucide package）
const PACK_ICON =
  '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73Z"/><path d="M12 22V12"/><path d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"/>'
</script>

<template>
  <section class="page">
    <header class="head">
      <div>
        <h2 class="display">技能</h2>
      </div>
      <span class="badge jade">{{ packs.enabledPacks.length }} 个技能包已启用</span>
    </header>

    <div class="content">
      <div class="section-head">
        <div>
          <h3 class="display">内置技能</h3>
        </div>
        <span class="badge">{{ skills.length }} 项可用</span>
      </div>
      <div class="grid">
        <article v-for="s in skills" :key="s.name" class="card">
          <span class="ico" v-html="icon(s.name)" />
          <div class="body">
            <h3>{{ s.display }}</h3>
            <p>{{ s.description }}</p>
          </div>
        </article>
      </div>

      <template v-if="fileTools.length">
        <div class="section-head tight">
          <div>
            <h3 class="display">文件沙箱</h3>
          </div>
          <span class="badge">{{ fileTools.length }} 个文件工具</span>
        </div>
        <div class="grid">
          <article v-for="t in fileTools" :key="t.name" class="card">
            <span class="ico file" v-html="fileIcon(t.name)" />
            <div class="body">
              <h3>{{ t.display }}</h3>
              <p>{{ t.description }}</p>
            </div>
          </article>
        </div>
      </template>

      <template v-if="host.supported">
        <div class="section-head tight">
          <div>
            <h3 class="display">本机能力</h3>
          </div>
          <span class="badge">{{ hostStatus }}</span>
        </div>
        <div v-if="hostTools.length" class="grid">
          <article v-for="t in hostTools" :key="t.name" class="card">
            <span class="ico file" v-html="fileIcon(t.name)" />
            <div class="body">
              <h3>{{ t.display }}</h3>
              <p>{{ t.description }}</p>
            </div>
          </article>
        </div>
        <p v-else class="empty">本机能力当前已关闭。开启后，命令执行与文件操作会在工作模式中可用。</p>
      </template>

      <div class="section-head">
        <div>
          <h3 class="display">技能市场</h3>
        </div>
        <button class="import-btn" @click="openImport">导入技能</button>
      </div>

      <div v-if="packs.packs.length" class="grid">
        <article v-for="p in packs.packs" :key="p.id" :class="['card', 'pack', { off: !p.enabled }]">
          <span class="ico pack-ico" v-html="svg(PACK_ICON)" />
          <div class="body">
            <div class="pack-top">
              <h3>{{ p.name }}</h3>
              <span :class="['badge', 'tiny', p.builtin ? 'warn' : 'brand']">{{ p.builtin ? '内置' : '导入' }}</span>
            </div>
            <p>{{ p.description }}</p>
            <div class="pack-foot">
              <button
                :class="['switch', { on: p.enabled }]"
                role="switch"
                :aria-checked="p.enabled"
                :title="p.enabled ? '停用' : '启用'"
                @click="packs.togglePack(p.id)"
              >
                <span class="knob" />
              </button>
              <span class="state">{{ p.enabled ? '已启用' : '已停用' }}</span>
              <span class="flex1" />
              <button v-if="!p.builtin" class="mini" title="导出为 JSON 文件" @click="exportPack(p)">导出</button>
              <button class="mini del" :title="p.builtin ? '移除内置技能' : '删除技能包'" @click="pendingDelete = p">删除</button>
            </div>
          </div>
        </article>
      </div>
      <p v-else class="empty">市场还没有技能包：从下方内置模板一键添加，或点击右上角「导入技能」。</p>

      <template v-if="packs.availableTemplates.length">
        <div class="section-head tight">
          <div>
            <h3 class="display">内置模板</h3>
          </div>
        </div>
        <div class="grid">
          <article v-for="t in packs.availableTemplates" :key="t.id" class="card tpl">
            <span class="ico tpl-ico" v-html="svg(PACK_ICON)" />
            <div class="body">
              <h3>{{ t.name }}</h3>
              <p>{{ t.description }}</p>
              <div class="pack-foot">
                <button class="mini add" @click="addTemplate(t.id, t.name)">＋ 一键添加</button>
              </div>
            </div>
          </article>
        </div>
      </template>
    </div>

    <Teleport to="body">
      <div v-if="importOpen" class="modal-mask" @click.self="importOpen = false">
        <div class="modal" role="dialog" aria-modal="true">
          <h3>导入技能包</h3>
          <p class="sub">粘贴技能包 JSON（必填字段 name / description / prompt），或选择本地 .json 文件。</p>
          <textarea
            v-model="importText"
            class="import-area"
            rows="10"
            spellcheck="false"
            placeholder='{"name":"技能名","description":"一句话用途","prompt":"技能要求…"}'
          />
          <div class="modal-foot">
            <input ref="fileInput" type="file" accept=".json,application/json" class="file-hidden" @change="onPickFile" />
            <button class="ghost" @click="fileInput?.click()">选择文件…</button>
            <span class="flex1" />
            <button class="ghost" @click="importOpen = false">取消</button>
            <button class="primary" :disabled="!importText.trim()" @click="doImport">导入</button>
          </div>
        </div>
      </div>
    </Teleport>

    <ConfirmDialog
      :open="!!pendingDelete"
      :title="deleteTitle()"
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
.sub { margin: 4px 0 0; color: var(--text-2); font-size: 12.5px; line-height: 1.6; }
.content { flex: 1; min-height: 0; overflow-y: auto; padding-bottom: 22px; }
.grid {
  padding: 20px clamp(20px, 4vw, 40px);
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 14px;
  align-content: start;
}
.section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px clamp(20px, 4vw, 40px) 0;
  border-top: 1px solid var(--border);
}
.section-head.tight { margin-top: 8px; }
.section-head h3 { margin: 0; font-size: 15px; }
.section-head .sub { margin-top: 3px; }
.import-btn { flex: 0 0 auto; }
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
.ico :deep(svg) { width: 18px; height: 18px; display: block; }
.ico.file {
  background: linear-gradient(140deg, color-mix(in srgb, var(--info) 12%, var(--panel)), var(--panel-2));
  border-color: color-mix(in srgb, var(--info) 22%, transparent);
  color: var(--info);
}
.ico.pack-ico {
  background: linear-gradient(140deg, var(--jade-soft), color-mix(in srgb, var(--jade) 8%, var(--panel)));
  border-color: color-mix(in srgb, var(--jade) 20%, transparent);
  color: var(--jade-text);
}
.ico.tpl-ico {
  background: var(--panel-2);
  border-color: var(--border);
  color: var(--text-2);
}
.body { min-width: 0; flex: 1; }
.body h3 { margin: 2px 0 6px; font-size: 14px; color: var(--text); }
.body p { margin: 0; font-size: 12.5px; line-height: 1.65; color: var(--text-2); }

/* ---- 技能市场卡片 ---- */
.pack.off { opacity: 0.72; }
.pack-top { display: flex; align-items: center; gap: 8px; }
.pack-top h3 { margin: 2px 0 6px; }
.badge.tiny { font-size: 11px; padding: 2px 8px; flex: 0 0 auto; }
.pack-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.pack-foot .state { font-size: 11.5px; color: var(--text-2); }
.pack-foot .flex1, .modal-foot .flex1 { flex: 1; }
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

/* ---- 导入弹窗 ---- */
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
}
.modal {
  width: min(560px, calc(100vw - 40px));
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  padding: 20px 22px 16px;
  animation: pop-in 0.14s var(--ease-out);
}
@keyframes pop-in {
  from { transform: scale(0.96); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
}
.modal h3 { margin: 0 0 6px; font-size: 15px; }
.modal .sub { margin: 0 0 12px; }
.import-area {
  width: 100%;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  resize: vertical;
}
.modal-foot { display: flex; align-items: center; gap: 10px; margin-top: 14px; }
.file-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

/* 窄屏（≤820px）：统一宽度 min(92vw, 原宽)，启停开关与迷你按钮触控化 */
@media (max-width: 820px) {
  .modal { width: min(92vw, 560px); }
  .head, .section-head { flex-wrap: wrap; }
  .pack-foot { flex-wrap: wrap; }
  .switch { width: 44px; height: 26px; }
  .switch .knob { width: 20px; height: 20px; top: 3px; }
  .switch.on .knob { left: 21px; }
  .mini { min-height: 34px; }
  .grid { gap: 12px; }
}
</style>
