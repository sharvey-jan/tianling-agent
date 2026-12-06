<script setup lang="ts">
/**
 * 智能体活动流：把编排过程中的 activities 渲染成带状态的时间线。
 * 类型映射见 KIND_LABEL（kb/模型/工具/技能/…）；相邻且同类型同名的活动合并为一行，
 * 多条目行可展开逐条查看，单条目行可展开输出；完成后自动折叠，用户手动展开后不再自动收起。
 */
import { computed, ref, watch } from 'vue'
import type { ActivityKind, OrchActivity, OrchState } from '../stores/chat'

const props = defineProps<{ orch: OrchState; rerunning?: boolean }>()
const emit = defineEmits<{ (e: 'rerun', stepIndex: number): void }>()

const expanded = ref<Set<string>>(new Set())

function toggle(id: string) {
  const s = new Set(expanded.value)
  if (s.has(id)) s.delete(id)
  else s.add(id)
  expanded.value = s
}

const KIND_LABEL: Record<ActivityKind, string> = {
  thinking: '思考',
  kb: '检索',
  model: '模型',
  tool: '工具',
  skill: '技能',
  mcp: 'MCP',
  web: '搜索',
  file: '文件',
  shell: '命令',
  pc: '本机',
  draft: '撰写',
  review: '评审',
  artifact: '成果',
  context: '整理',
  error: '错误',
}

const kindLabel = (k: ActivityKind) => KIND_LABEL[k] || '动作'
/** 兼容历史记录里的「沙箱 · / 技能 · 」前缀 */
const cleanTitle = (t: string) => t.replace(/^(沙箱|技能)\s*·\s*/, '')

const activities = computed(() => props.orch.activities ?? [])

interface AgRow {
  id: string
  kind: ActivityKind
  title: string
  items: OrchActivity[]
}

/** 把相邻、同类型且同名的活动合并成一行（例如连续的「读取文件」）。 */
const rows = computed<AgRow[]>(() => {
  const out: AgRow[] = []
  for (const a of activities.value) {
    if (a.kind === 'thinking') continue
    const last = out[out.length - 1]
    if (last && last.kind === a.kind && cleanTitle(last.title) === cleanTitle(a.title)) {
      last.items.push(a)
      continue
    }
    out.push({ id: a.id, kind: a.kind, title: a.title, items: [a] })
  }
  return out
})

function rowStatus(r: AgRow): 'running' | 'failed' | 'done' {
  if (r.items.some((i) => i.status === 'running')) return 'running'
  if (r.items.some((i) => i.status === 'failed')) return 'failed'
  return 'done'
}
const rowOutput = (r: AgRow) => (r.items.length === 1 ? r.items[0].output : '')
const rowClickable = (r: AgRow) => r.items.length > 1 || !!rowOutput(r)
function toggleRow(r: AgRow) {
  if (!rowClickable(r)) return
  toggle(r.items.length > 1 ? `g:${r.id}` : r.items[0].id)
}
const isRowExpanded = (r: AgRow) => expanded.value.has(r.items.length > 1 ? `g:${r.id}` : r.items[0].id)
const total = computed(() => props.orch.steps.length)
const doneCount = computed(() => props.orch.steps.filter((s) => s.status === 'done').length)
const running = computed(() =>
  activities.value.some((a) => a.status === 'running') ||
  props.orch.steps.some((s) => s.status === 'running' || s.status === 'revising'),
)
const failed = computed(() => activities.value.some((a) => a.status === 'failed'))
const finished = computed(
  () => activities.value.length > 0 && !running.value && !failed.value,
)

/** 完成后自动折叠编排过程；用户手动展开后不再自动收起。 */
const collapsed = ref(false)
watch(
  finished,
  (v) => {
    collapsed.value = v
  },
  { immediate: true },
)

function toggleCollapse() {
  if (running.value || !activities.value.length) return
  collapsed.value = !collapsed.value
}

const stateText = computed(() => {
  if (failed.value) return '执行中断'
  if (running.value) return total.value ? `执行中 ${doneCount.value}/${total.value}` : '执行中'
  if (total.value) return props.orch.criticPass === false ? '修订完成' : '已完成'
  return ''
})

/** 撰写行对应的步骤下标（活动 id 形如 draft-2） */
function stepIndexOf(r: AgRow): number {
  const m = /draft-(\d+)/.exec(r.items[0]?.id ?? '')
  return m ? Number(m[1]) : -1
}
/** 失败步骤行可显示「重跑」小按钮（重跑进行中时全部禁用） */
const canRerun = (r: AgRow) =>
  r.kind === 'draft' && r.items.length === 1 && rowStatus(r) === 'failed' && !props.rerunning && stepIndexOf(r) >= 0
/** 撰写行对应步骤的依赖（0-based 下标，展示时 +1） */
function stepDeps(r: AgRow): number[] {
  if (r.kind !== 'draft') return []
  const idx = stepIndexOf(r)
  if (idx < 0) return []
  return props.orch.steps[idx]?.deps ?? []
}
const depsText = (r: AgRow) => stepDeps(r).map((d) => d + 1).join('、')
</script>

<template>
  <div class="ag">
    <header :class="['ag-head', { clickable: finished }]" @click="toggleCollapse">
      <span class="ag-pulse" :class="{ live: running, fail: failed }" />
      <span class="ag-title">智能体运行</span>
      <span class="ag-count">{{ activities.length }} 个动作</span>
      <span class="ag-state">{{ stateText }}</span>
      <span v-if="finished" class="ag-toggle">{{ collapsed ? '展开' : '收起' }}</span>
    </header>

    <template v-if="!collapsed">
      <div v-if="orch.thinking || orch.paused" :class="['ag-think', { paused: orch.paused }]">
        <span class="ag-dots"><i /><i /><i /></span>
        <span class="ag-think-text">{{ orch.thinking }}</span>
      </div>

      <ol class="ag-list">
        <li v-for="r in rows" :key="r.id" :class="['ag-act', r.kind, rowStatus(r)]">
          <span class="ag-rail"><span class="ag-node" /></span>
          <div class="ag-main">
            <div :class="['ag-row', { clickable: rowClickable(r) }]" @click="toggleRow(r)">
              <span class="ag-kind">{{ kindLabel(r.kind) }}</span>
              <span class="ag-name">{{ cleanTitle(r.title) }}</span>
              <span v-if="depsText(r)" class="ag-deps" :title="`依赖步骤 ${depsText(r)}`">依赖 {{ depsText(r) }}</span>
              <span
                v-if="r.items.length === 1 && r.items[0].detail && r.kind !== 'draft'"
                class="ag-detail"
              >{{ r.items[0].detail }}</span>
              <span v-if="r.items.length > 1" class="ag-more">×{{ r.items.length }}</span>
              <span v-if="r.items.length === 1 && r.items[0].meta" class="ag-meta">{{ r.items[0].meta }}</span>
              <span class="ag-status">
                <span v-if="rowStatus(r) === 'running'" class="ag-spin" />
                <span v-else-if="rowStatus(r) === 'failed'" class="ag-fail">!</span>
              </span>
              <button v-if="canRerun(r)" class="ag-rerun" type="button" title="单独重跑该失败步骤" @click.stop="emit('rerun', stepIndexOf(r))">
                重跑
              </button>
              <span v-if="rowClickable(r)" class="ag-caret">{{ isRowExpanded(r) ? '收起' : '展开' }}</span>
            </div>

            <!-- 合并后的同类动作：展开时逐条列出 -->
            <div v-if="r.items.length > 1 && isRowExpanded(r)" class="ag-out">
              <div v-for="it in r.items" :key="it.id" class="ag-subrow">
                <span class="ag-subdetail">{{ it.detail || '—' }}</span>
                <span v-if="it.meta" class="ag-submeta">{{ it.meta }}</span>
                <span v-if="it.status === 'failed'" class="ag-fail">!</span>
              </div>
            </div>

            <!-- 单条动作：展开输出 -->
            <div v-else-if="rowOutput(r) && isRowExpanded(r)" class="ag-out">
              <pre>{{ rowOutput(r) }}<span v-if="rowStatus(r) === 'running'" class="ag-cursor">▍</span></pre>
            </div>
          </div>
        </li>
      </ol>
    </template>
  </div>
</template>

<style scoped>
.ag {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 11px 14px 9px;
  margin-bottom: 12px;
}

/* ---- 头部 ---- */
.ag-head { display: flex; align-items: center; gap: 8px; }
.ag-head.clickable { cursor: pointer; }
.ag-head.clickable:hover .ag-toggle { color: var(--seal-text); }
.ag-pulse { width: 6px; height: 6px; border-radius: 50%; background: var(--text-2); flex: 0 0 auto; }
.ag-pulse.live { background: var(--seal); animation: pulse 1.4s var(--ease-out) infinite; }
.ag-pulse.fail { background: var(--seal); animation: none; }
@keyframes pulse {
  0% { box-shadow: 0 0 0 0 rgba(192, 53, 31, 0.3); }
  70% { box-shadow: 0 0 0 6px rgba(192, 53, 31, 0); }
  100% { box-shadow: 0 0 0 0 rgba(192, 53, 31, 0); }
}
.ag-title { font-size: 12.5px; font-weight: 600; color: var(--text); }
.ag-count {
  font-size: 11px;
  color: var(--text-2);
  padding-left: 8px;
  border-left: 1px solid var(--border);
}
.ag-state { margin-left: auto; font-size: 11px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.ag-toggle { font-size: 11px; color: var(--text-2); flex: 0 0 auto; }

/* ---- 单行思考 ---- */
.ag-think {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0 4px;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 11.5px;
  min-width: 0;
}
.ag-dots { display: inline-flex; gap: 3px; flex: 0 0 auto; }
.ag-dots i {
  width: 3px; height: 3px; border-radius: 50%;
  background: var(--text-2);
  animation: dot 1.2s var(--ease-out) infinite;
}
.ag-dots i:nth-child(2) { animation-delay: 0.15s; }
.ag-dots i:nth-child(3) { animation-delay: 0.3s; }
@keyframes dot { 0%, 60%, 100% { opacity: 0.3; } 30% { opacity: 1; } }
.ag-think-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ag-think.paused {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 10%, transparent);
}

/* 失败步骤行内的重跑小按钮 */
.ag-rerun {
  flex: 0 0 auto;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--seal-text);
  background: var(--seal-soft);
  border: none;
  border-radius: 999px;
  padding: 1px 8px;
  cursor: pointer;
}
.ag-rerun:hover { filter: brightness(1.08); }

/* ---- 活动流 ---- */
.ag-list { list-style: none; margin: 4px 0 0; padding: 0; }
.ag-act {
  --c: var(--text-2);
  display: flex;
  gap: 10px;
  animation: ag-in 0.18s var(--ease-out);
}
@keyframes ag-in { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }
.ag-act.kb { --c: var(--info); }
.ag-act.model { --c: var(--seal); }
.ag-act.draft { --c: var(--jade); }
.ag-act.review { --c: var(--warn); }
.ag-act.artifact { --c: var(--seal); }
.ag-act.tool { --c: var(--info); }
.ag-act.skill { --c: #7a5cc0; }
.ag-act.mcp { --c: #2e9c8a; }
.ag-act.web { --c: var(--jade); }
.ag-act.file { --c: var(--info); }
.ag-act.shell { --c: #c07a2a; }
.ag-act.pc { --c: #3d7fbf; }
.ag-act.context { --c: var(--warn); }
.ag-act.error { --c: var(--seal); }

.ag-rail { position: relative; flex: 0 0 12px; display: flex; justify-content: center; padding-top: 9px; }
.ag-node { width: 6px; height: 6px; border-radius: 50%; background: var(--border-strong); z-index: 1; }
.ag-act:not(:last-child) .ag-rail::after {
  content: '';
  position: absolute;
  left: 50%; top: 15px; bottom: -6px;
  width: 1px;
  transform: translateX(-50%);
  background: var(--border);
}
.ag-act.done .ag-node { background: color-mix(in srgb, var(--c) 55%, var(--border-strong)); }
.ag-act.running .ag-node, .ag-act.revising .ag-node {
  background: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 14%, transparent);
}
.ag-act.failed .ag-node { background: var(--seal); }

.ag-main { flex: 1; min-width: 0; padding: 3px 0 6px; }
.ag-row { display: flex; align-items: center; gap: 8px; min-height: 23px; }
.ag-row.clickable { cursor: pointer; }
.ag-kind {
  flex: 0 0 auto;
  font-size: 10px;
  line-height: 1.5;
  letter-spacing: 0.04em;
  color: var(--c);
  background: color-mix(in srgb, var(--c) 10%, transparent);
  border-radius: 4px;
  padding: 0 5px;
}
.ag-name { flex: 0 0 auto; font-size: 12.5px; color: var(--text); }
.ag-deps {
  flex: 0 0 auto;
  font-size: 10px;
  line-height: 1.6;
  color: var(--text-2);
  background: var(--panel-2);
  border-radius: 999px;
  padding: 0 6px;
  white-space: nowrap;
}
.ag-act.draft .ag-name, .ag-act.artifact .ag-name { font-weight: 600; }
.ag-detail {
  font-size: 11.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.ag-meta {
  margin-left: auto;
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--text-2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.ag-status { display: flex; align-items: center; flex: 0 0 auto; }
.ag-spin {
  width: 10px; height: 10px;
  border-radius: 50%;
  border: 1.5px solid var(--border-strong);
  border-top-color: var(--c);
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.ag-fail {
  width: 14px; height: 14px;
  display: grid; place-items: center;
  border-radius: 50%;
  background: var(--seal-soft);
  color: var(--seal-text);
  font-size: 9px;
  font-weight: 700;
}
.ag-caret { flex: 0 0 auto; font-size: 10.5px; color: var(--text-2); }
.ag-row:hover .ag-caret { color: var(--seal-text); }

/* 合并计数徽标 */
.ag-more {
  flex: 0 0 auto;
  font-size: 10px;
  font-weight: 600;
  color: var(--c);
  background: color-mix(in srgb, var(--c) 10%, transparent);
  border-radius: 999px;
  padding: 0 6px;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
}

/* 合并动作展开后的逐条明细 */
.ag-subrow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
  border-top: 1px dashed var(--border);
}
.ag-subrow:first-child { border-top: none; }
.ag-subdetail {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-submeta {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--text-2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.ag-out {
  margin: 5px 0 3px;
  background: var(--panel-2);
  border-radius: 8px;
  padding: 8px 10px;
  animation: reveal 0.16s var(--ease-out);
}
@keyframes reveal { from { opacity: 0; } to { opacity: 1; } }
.ag-out pre {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 200px;
  overflow-y: auto;
}
.ag-cursor { color: var(--seal); animation: blink 1s steps(2) infinite; }
@keyframes blink { 50% { opacity: 0; } }

/* 窄屏（≤820px）：活动流展开行触控友好 */
@media (max-width: 820px) {
  .ag { padding: 10px 12px 8px; }
  .ag-head { min-height: 32px; }
  .ag-row { min-height: 32px; }
  .ag-row.clickable { min-height: 40px; }
}
</style>
