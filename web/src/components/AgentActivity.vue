<script setup lang="ts">
/**
 * 智能体执行过程：参考 Copilot / Codex / Qoder 的「过程摘要」呈现——
 * 默认只给一行结论式状态 + 步骤进度条，运行中再补一行实时动态，不逐条罗列动作；
 * 展开后才按步骤分组显示检索 / 工具调用明细与各步骤产出，失败步骤可直接重跑。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { ActivityKind, OrchActivity, OrchState } from '../stores/chat'

const props = defineProps<{ orch: OrchState; rerunning?: boolean }>()
const emit = defineEmits<{ (e: 'rerun', stepIndex: number): void }>()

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
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
const tailLine = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop() ?? ''

const activities = computed(() => props.orch.activities ?? [])
const steps = computed(() => props.orch.steps ?? [])

const running = computed(
  () =>
    activities.value.some((a) => a.status === 'running') ||
    steps.value.some((s) => s.status === 'running' || s.status === 'revising'),
)
const failed = computed(
  () => activities.value.some((a) => a.status === 'failed') || steps.value.some((s) => s.status === 'failed'),
)
const finished = computed(() => activities.value.length > 0 && !running.value && !failed.value)

/** 活动归属的步骤下标（后端 id 形如 model-N / kb-N / call-N-xxx，前端补充 draft-N）。 */
function stepIndexOfId(id: string): number {
  const m = /^(?:model|draft|kb|call)-(\d+)/.exec(id)
  return m ? Number(m[1]) : -1
}

interface ActRow {
  id: string
  kind: ActivityKind
  title: string
  items: OrchActivity[]
}

/** 相邻、同类型且同名的活动合并成一行（例如连续的「读取文件」）。 */
function mergeRows(list: OrchActivity[]): ActRow[] {
  const out: ActRow[] = []
  for (const a of list) {
    const last = out[out.length - 1]
    if (last && last.kind === a.kind && cleanTitle(last.title) === cleanTitle(a.title)) {
      last.items.push(a)
      continue
    }
    out.push({ id: a.id, kind: a.kind, title: a.title, items: [a] })
  }
  return out
}

const PREP_KINDS = new Set<ActivityKind>(['mcp', 'skill'])

interface StepGroup {
  index: number
  title: string
  status: string
  output: string
  rows: ActRow[]
}

/** 步骤分组：每步只保留检索与工具调用明细（模型生成/撰写由步骤标题与产出承载）。 */
const stepGroups = computed<StepGroup[]>(() => {
  const byStep = new Map<number, OrchActivity[]>()
  for (const a of activities.value) {
    if (a.kind === 'thinking' || a.kind === 'model' || a.kind === 'draft') continue
    const idx = stepIndexOfId(a.id)
    if (idx < 0 || !steps.value[idx]) continue
    const list = byStep.get(idx) ?? []
    list.push(a)
    byStep.set(idx, list)
  }
  return steps.value.map((st, i) => ({
    index: i,
    title: st.title,
    status: st.status,
    output: st.output ?? '',
    rows: mergeRows(byStep.get(i) ?? []),
  }))
})

/** 准备阶段（连接 MCP、注入技能包等）：以小标签展示，不占列表行。 */
const prepChips = computed(() =>
  activities.value
    .filter((a) => a.kind !== 'thinking' && stepIndexOfId(a.id) < 0 && PREP_KINDS.has(a.kind))
    .map((a) => {
      const extra = a.meta || (a.detail ? clip(a.detail, 40) : '')
      return { id: a.id, text: `${cleanTitle(a.title)}${extra ? ` · ${extra}` : ''}`, title: a.detail || a.title }
    }),
)

/** 收尾阶段（评审、成果、错误、上下文整理等）。 */
const tailRows = computed(() =>
  mergeRows(
    activities.value.filter(
      (a) => a.kind !== 'thinking' && stepIndexOfId(a.id) < 0 && !PREP_KINDS.has(a.kind),
    ),
  ),
)

interface Section {
  key: string
  /** 步骤下标；-1 表示收尾区 */
  index: number
  title?: string
  status?: string
  output?: string
  rows: ActRow[]
}
const sections = computed<Section[]>(() => {
  const out: Section[] = stepGroups.value.map((g) => ({
    key: `step-${g.index}`,
    index: g.index,
    title: g.title,
    status: g.status,
    output: g.output,
    rows: g.rows,
  }))
  if (tailRows.value.length) out.push({ key: 'tail', index: -1, rows: tailRows.value })
  return out
})

const currentStep = computed(() => steps.value.find((s) => s.status === 'running' || s.status === 'revising'))
const failedStep = computed(() => steps.value.find((s) => s.status === 'failed'))
const doneSteps = computed(() => steps.value.filter((s) => s.status === 'done').length)
const toolCalls = computed(() => activities.value.filter((a) => a.id.startsWith('call-')).length)

/* ---- 用时：仅当本次会话亲眼看到运行过程时才展示 ---- */
const startedAt = ref<number | null>(null)
const endedAt = ref<number | null>(null)
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
watch(
  running,
  (v) => {
    if (v) {
      if (startedAt.value === null) startedAt.value = Date.now()
      endedAt.value = null
      if (!timer) timer = setInterval(() => (now.value = Date.now()), 1000)
    } else {
      endedAt.value = Date.now()
      if (timer) {
        clearInterval(timer)
        timer = undefined
      }
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
const elapsed = computed(() => {
  if (startedAt.value === null) return ''
  const ms = (endedAt.value ?? now.value) - startedAt.value
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`
})

const summary = computed(() => {
  const n = steps.value.length
  if (props.orch.paused) return props.orch.thinking || '已暂停'
  if (running.value) {
    const cur = currentStep.value
    if (cur) return `正在执行第 ${steps.value.indexOf(cur) + 1}/${n} 步 · ${cur.title}`
    return props.orch.thinking || '正在准备…'
  }
  if (failed.value) return `执行中断${failedStep.value ? ` · ${failedStep.value.title}` : ''}`
  const stopped = props.orch.thinking ?? ''
  if (/停止|取消/.test(stopped)) return stopped
  if (finished.value) {
    if (!n) return '已完成'
    return `已完成 ${n} 个步骤${props.orch.criticPass === false ? '，并按评审修订' : ''}`
  }
  return '智能体执行过程'
})

const metaText = computed(() => {
  const parts: string[] = []
  if (steps.value.length) parts.push(`${doneSteps.value}/${steps.value.length} 步`)
  if (toolCalls.value) parts.push(`${toolCalls.value} 次工具调用`)
  if (elapsed.value) parts.push(elapsed.value)
  return parts.join(' · ')
})

/** 运行中的实时动态：优先工具动作，其次正在撰写的最新一行。 */
const liveText = computed(() => {
  const lastTool = [...activities.value]
    .reverse()
    .find((a) => a.status === 'running' && a.kind !== 'thinking' && a.kind !== 'model' && a.kind !== 'draft')
  if (lastTool) {
    const detail = lastTool.detail ? ` · ${clip(lastTool.detail, 80)}` : ''
    return `${kindLabel(lastTool.kind)} · ${cleanTitle(lastTool.title)}${detail}`
  }
  const out = currentStep.value?.output ?? ''
  if (out.trim()) return `正在撰写：${clip(tailLine(out), 90)}`
  return props.orch.thinking || '正在准备…'
})

/* ---- 展开状态：默认收起，用户手动展开后不再自动收起 ---- */
const open = ref(false)
const userToggled = ref(false)
function toggleOpen() {
  userToggled.value = true
  open.value = !open.value
}
watch(finished, (v) => {
  if (v && !userToggled.value) open.value = false
})

const expanded = ref<Set<string>>(new Set())
function toggle(key: string) {
  const s = new Set(expanded.value)
  if (s.has(key)) s.delete(key)
  else s.add(key)
  expanded.value = s
}
const stepKey = (i: number) => `s:${i}`
const rowKey = (r: ActRow) => (r.items.length > 1 ? `g:${r.id}` : r.items[0].id)
const isStepOpen = (i: number) => expanded.value.has(stepKey(i))
const isRowOpen = (r: ActRow) => expanded.value.has(rowKey(r))

function rowStatus(r: ActRow): 'running' | 'failed' | 'done' {
  if (r.items.some((i) => i.status === 'running')) return 'running'
  if (r.items.some((i) => i.status === 'failed')) return 'failed'
  return 'done'
}
const rowDetail = (r: ActRow) => (r.items.length === 1 ? r.items[0].detail ?? '' : '')
const rowMeta = (r: ActRow) => (r.items.length === 1 ? r.items[0].meta ?? '' : '')
const rowOutput = (r: ActRow) => (r.items.length === 1 ? r.items[0].output ?? '' : '')
const rowClickable = (r: ActRow) => r.items.length > 1 || !!rowOutput(r)
function toggleRow(r: ActRow) {
  if (!rowClickable(r)) return
  toggle(rowKey(r))
}

function iconOf(status?: string): 'running' | 'failed' | 'done' | 'pending' {
  if (status === 'running' || status === 'revising') return 'running'
  if (status === 'failed') return 'failed'
  if (status === 'done') return 'done'
  return 'pending'
}
const headIcon = computed(() => (failed.value ? 'failed' : running.value ? 'running' : finished.value ? 'done' : 'pending'))

function stepMeta(sec: Section): string {
  const len = sec.output ? Array.from(sec.output).length : 0
  if (len) return `${len} 字`
  if (sec.status === 'running' || sec.status === 'revising') return '执行中'
  if (sec.status === 'failed') return '失败'
  if (sec.status === 'pending') return '待执行'
  return ''
}
const canRerun = (sec: Section) => sec.index >= 0 && sec.status === 'failed' && !props.rerunning
</script>

<template>
  <div :class="['px', { open, running, failed, done: finished }]">
    <button type="button" class="px-head" :aria-expanded="open" @click="toggleOpen">
      <span :class="['px-ico', headIcon]">{{ headIcon === 'done' ? '✓' : headIcon === 'failed' ? '!' : '' }}</span>
      <span class="px-summary" :title="summary">{{ summary }}</span>
      <span v-if="metaText" class="px-meta">{{ metaText }}</span>
      <span class="px-chev" />
    </button>

    <div v-if="running && !open" class="px-live">
      <span class="px-dots"><i /><i /><i /></span>
      <span class="px-live-text" :title="liveText">{{ liveText }}</span>
    </div>

    <div v-if="stepGroups.length" class="px-strip">
      <span
        v-for="g in stepGroups"
        :key="g.index"
        :class="['px-chip', g.status]"
        :title="`${g.index + 1}. ${g.title}`"
      >
        <span :class="['px-ico', 'sm', iconOf(g.status)]">
          {{ iconOf(g.status) === 'done' ? '✓' : iconOf(g.status) === 'failed' ? '!' : '' }}
        </span>
        <span class="px-chip-n">{{ g.index + 1 }}</span>
        <span class="px-chip-t">{{ g.title }}</span>
      </span>
    </div>

    <div v-if="open" class="px-body">
      <div v-if="orch.goal" class="px-goal" :title="orch.goal">目标：{{ orch.goal }}</div>

      <div v-if="prepChips.length" class="px-prep">
        <span v-for="c in prepChips" :key="c.id" class="px-prep-chip" :title="c.title">{{ c.text }}</span>
      </div>

      <div v-for="sec in sections" :key="sec.key" :class="['px-sec', sec.index < 0 ? 'tail' : sec.status]">
        <div v-if="sec.index >= 0" class="px-step-head" @click="toggle(stepKey(sec.index))">
          <span :class="['px-ico', iconOf(sec.status)]">
            {{ iconOf(sec.status) === 'done' ? '✓' : iconOf(sec.status) === 'failed' ? '!' : '' }}
          </span>
          <span class="px-step-title" :title="sec.title">{{ sec.index + 1 }}. {{ sec.title }}</span>
          <span v-if="stepMeta(sec)" class="px-step-meta">{{ stepMeta(sec) }}</span>
          <button
            v-if="canRerun(sec)"
            class="px-rerun"
            type="button"
            title="单独重跑该失败步骤"
            @click.stop="emit('rerun', sec.index)"
          >重跑</button>
          <span v-if="sec.output" class="px-caret">{{ isStepOpen(sec.index) ? '收起产出' : '查看产出' }}</span>
        </div>

        <div v-if="sec.rows.length" class="px-acts">
          <template v-for="r in sec.rows" :key="r.id">
            <div :class="['px-act', rowStatus(r), { clickable: rowClickable(r) }]" @click="toggleRow(r)">
              <span :class="['px-ico', 'sm', rowStatus(r)]">
                {{ rowStatus(r) === 'done' ? '✓' : rowStatus(r) === 'failed' ? '!' : '' }}
              </span>
              <span class="px-act-name">{{ cleanTitle(r.title) }}</span>
              <span v-if="rowDetail(r)" class="px-act-detail" :title="rowDetail(r)">{{ rowDetail(r) }}</span>
              <span v-if="r.items.length > 1" class="px-more">×{{ r.items.length }}</span>
              <span v-if="rowMeta(r)" class="px-act-meta">{{ rowMeta(r) }}</span>
            </div>
            <div v-if="rowClickable(r) && isRowOpen(r)" class="px-out">
              <template v-if="r.items.length > 1">
                <div v-for="it in r.items" :key="it.id" class="px-sub">
                  <span class="px-sub-detail">{{ it.detail || '—' }}</span>
                  <span v-if="it.meta" class="px-sub-meta">{{ it.meta }}</span>
                  <span v-if="it.status === 'failed'" class="px-ico sm failed">!</span>
                </div>
              </template>
              <pre v-else>{{ rowOutput(r) }}</pre>
            </div>
          </template>
        </div>

        <div v-if="sec.index >= 0 && sec.output && isStepOpen(sec.index)" class="px-out">
          <pre>{{ sec.output }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.px {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
  margin-bottom: 12px;
  overflow: hidden;
}

/* ---- 状态图标 ---- */
.px-ico {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  color: var(--text-2);
}
.px-ico.sm { width: 12px; height: 12px; font-size: 8px; }
.px-ico.done { color: var(--jade); }
.px-ico.failed { background: var(--seal-soft); color: var(--seal-text); }
.px-ico.pending { border: 1.5px solid var(--border-strong); }
.px-ico.running {
  border: 1.5px solid var(--border-strong);
  border-top-color: var(--seal);
  animation: px-spin 0.8s linear infinite;
}
@keyframes px-spin { to { transform: rotate(360deg); } }

/* ---- 头部：一行结论式状态 ---- */
.px-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 9px 12px;
  background: transparent;
  border: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.px-head:hover { background: var(--panel-2); }
.px-summary {
  font-size: 12.5px;
  color: var(--text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.px-meta {
  margin-left: auto;
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.px-chev {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  margin: -3px 2px 0 4px;
  border-right: 1.5px solid var(--text-2);
  border-bottom: 1.5px solid var(--text-2);
  transform: rotate(45deg);
  transition: transform 0.16s var(--ease-out);
}
.px.open .px-chev { transform: rotate(-135deg); margin-top: 3px; }

/* ---- 运行中的实时动态（收起时只显示一行） ---- */
.px-live {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 8px 34px;
  font-size: 11.5px;
  color: var(--text-2);
  min-width: 0;
}
.px-live-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.px-dots { display: inline-flex; gap: 3px; flex: 0 0 auto; }
.px-dots i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--text-2);
  animation: px-dot 1.2s var(--ease-out) infinite;
}
.px-dots i:nth-child(2) { animation-delay: 0.15s; }
.px-dots i:nth-child(3) { animation-delay: 0.3s; }
@keyframes px-dot { 0%, 60%, 100% { opacity: 0.3; } 30% { opacity: 1; } }

/* ---- 步骤进度条 ---- */
.px-strip { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 12px 10px; }
.px-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 2px 9px 2px 6px;
  border-radius: 999px;
  background: var(--panel-2);
  font-size: 11px;
  color: var(--text-2);
}
.px-chip.running, .px-chip.revising { color: var(--text); }
.px-chip.pending { opacity: 0.7; }
.px-chip-n { flex: 0 0 auto; font-variant-numeric: tabular-nums; }
.px-chip-t { min-width: 0; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ---- 展开后的明细 ---- */
.px-body { border-top: 1px solid var(--border); padding: 9px 12px 10px; }
.px-goal {
  font-size: 11.5px;
  color: var(--text-2);
  margin-bottom: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.px-prep { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 9px; }
.px-prep-chip {
  max-width: 100%;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--panel-2);
  font-size: 11px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.px-sec {
  border: 1px solid var(--border);
  border-radius: 10px;
  margin-bottom: 8px;
  overflow: hidden;
}
.px-sec:last-child { margin-bottom: 0; }
.px-sec.tail { border: none; border-radius: 0; }
.px-step-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  cursor: pointer;
}
.px-step-head:hover { background: var(--panel-2); }
.px-step-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.px-step-meta {
  margin-left: auto;
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.px-caret { flex: 0 0 auto; font-size: 10.5px; color: var(--text-2); }
.px-step-head:hover .px-caret { color: var(--seal-text); }
.px-rerun {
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
.px-rerun:hover { filter: brightness(1.08); }

.px-acts { padding: 0 10px 7px 28px; }
.px-sec.tail .px-acts { padding: 0 2px; }
.px-act {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 22px;
  font-size: 11.5px;
  color: var(--text-2);
}
.px-act.clickable { cursor: pointer; }
.px-act-name { flex: 0 0 auto; color: var(--text); }
.px-act-detail {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}
.px-act-meta {
  margin-left: auto;
  flex: 0 0 auto;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}
.px-more {
  flex: 0 0 auto;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.px-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
  border-top: 1px dashed var(--border);
}
.px-sub:first-child { border-top: none; }
.px-sub-detail {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.px-sub-meta { flex: 0 0 auto; font-size: 10.5px; }

.px-out {
  margin: 4px 10px 8px 28px;
  background: var(--panel-2);
  border-radius: 8px;
  padding: 8px 10px;
}
.px-sec.tail .px-out { margin-left: 12px; }
.px-out pre {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow-y: auto;
}

/* 窄屏（≤820px）：触控友好 */
@media (max-width: 820px) {
  .px-head { min-height: 36px; }
  .px-step-head { min-height: 36px; }
  .px-act.clickable { min-height: 32px; }
}
</style>
