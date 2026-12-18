/**
 * 插件后台任务仓库：自建任务、运行状态与运行日志的持久化（IndexedDB kv）。
 * 任务来源有两种：manifest 声明（tasks 字段）与插件运行时创建（tasks.create）；
 * 清单任务只允许启停，自建任务可增删改。调度与执行在 plugins/scheduler.ts。
 */
import { defineStore } from 'pinia'
import { kvGet, kvSet } from '../wasm/idb'
import { computeNextRun, MAX_TASKS_PER_PLUGIN, validateTaskDef } from '../plugins/taskdef'
import type { PluginManifest, PluginTaskDef } from '../plugins/types'

const CUSTOM_KEY = 'plugin-tasks:custom'
const STATE_KEY = 'plugin-tasks:state'
const LOGS_KEY = 'plugin-tasks:logs'
export const MAX_TASK_LOGS = 200

export type TaskTrigger = 'schedule' | 'manual' | 'catchup'
export type TaskStatus = 'ok' | 'error' | 'skipped'

export interface PluginTaskState {
  enabled: boolean
  nextRunAt?: number
  lastRunAt?: number
  lastStatus?: TaskStatus
  lastError?: string
  runs: number
}

export interface PluginTaskLogStep {
  id?: string
  type: string
  ok: boolean
  error?: string
  output?: string
}

export interface PluginTaskLog {
  pluginId: string
  taskId: string
  taskName: string
  trigger: TaskTrigger
  startedAt: number
  finishedAt: number
  ok: boolean
  error?: string
  steps: PluginTaskLogStep[]
}

export interface PluginTaskInfo {
  pluginId: string
  def: PluginTaskDef
  source: 'manifest' | 'custom'
  state: PluginTaskState
}

function defaultState(def: PluginTaskDef): PluginTaskState {
  return { enabled: def.enabled !== false, runs: 0 }
}

function finiteOrUndefined(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function sanitizeState(raw: unknown): Record<string, Record<string, PluginTaskState>> {
  const out: Record<string, Record<string, PluginTaskState>> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [pluginId, map] of Object.entries(raw as Record<string, unknown>)) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue
    const tasks: Record<string, PluginTaskState> = {}
    for (const [taskId, st] of Object.entries(map as Record<string, unknown>)) {
      if (!st || typeof st !== 'object' || Array.isArray(st)) continue
      const s = st as Record<string, unknown>
      const state: PluginTaskState = { enabled: s.enabled !== false, runs: finiteOrUndefined(s.runs) ?? 0 }
      const nextRunAt = finiteOrUndefined(s.nextRunAt)
      if (nextRunAt !== undefined) state.nextRunAt = nextRunAt
      const lastRunAt = finiteOrUndefined(s.lastRunAt)
      if (lastRunAt !== undefined) state.lastRunAt = lastRunAt
      if (s.lastStatus === 'ok' || s.lastStatus === 'error' || s.lastStatus === 'skipped') state.lastStatus = s.lastStatus
      if (typeof s.lastError === 'string') state.lastError = s.lastError
      tasks[taskId] = state
    }
    out[pluginId] = tasks
  }
  return out
}

function sanitizeLogs(raw: unknown): PluginTaskLog[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((l): l is PluginTaskLog => {
      const rec = l as Partial<PluginTaskLog> | null
      return !!rec && typeof rec.pluginId === 'string' && typeof rec.taskId === 'string'
        && typeof rec.startedAt === 'number' && Array.isArray(rec.steps)
    })
    .slice(0, MAX_TASK_LOGS)
}

export const useTaskStore = defineStore('pluginTasks', {
  state: () => ({
    loaded: false,
    /** 插件运行时创建的任务：{ [pluginId]: PluginTaskDef[] } */
    custom: {} as Record<string, PluginTaskDef[]>,
    /** 运行状态：{ [pluginId]: { [taskId]: PluginTaskState } } */
    state: {} as Record<string, Record<string, PluginTaskState>>,
    /** 最近运行日志（新的在前） */
    logs: [] as PluginTaskLog[],
  }),
  actions: {
    /** 载入持久化数据；损坏条目静默丢弃，不阻断启动。 */
    async load() {
      if (this.loaded) return
      this.loaded = true
      try {
        const raw = await kvGet(CUSTOM_KEY)
        if (raw) {
          const data = JSON.parse(raw)
          if (data && typeof data === 'object' && !Array.isArray(data)) {
            const out: Record<string, PluginTaskDef[]> = {}
            for (const [pluginId, list] of Object.entries(data as Record<string, unknown>)) {
              if (!Array.isArray(list)) continue
              const defs: PluginTaskDef[] = []
              for (const item of list) {
                const res = validateTaskDef(item)
                if (res.ok && !defs.some((d) => d.id === res.def.id)) defs.push(res.def)
              }
              if (defs.length) out[pluginId] = defs
            }
            this.custom = out
          }
        }
      } catch {
        // 损坏数据忽略
      }
      try {
        const raw = await kvGet(STATE_KEY)
        if (raw) this.state = sanitizeState(JSON.parse(raw))
      } catch {
        // 损坏数据忽略
      }
      try {
        const raw = await kvGet(LOGS_KEY)
        if (raw) this.logs = sanitizeLogs(JSON.parse(raw))
      } catch {
        // 损坏数据忽略
      }
    },

    async persistCustom() {
      try {
        await kvSet(CUSTOM_KEY, JSON.stringify(this.custom))
      } catch {
        // 配额不足时不阻断使用
      }
    },

    async persistState() {
      try {
        await kvSet(STATE_KEY, JSON.stringify(this.state))
      } catch {
        // 配额不足时不阻断使用
      }
    },

    async persistLogs() {
      try {
        await kvSet(LOGS_KEY, JSON.stringify(this.logs))
      } catch {
        // 配额不足时不阻断使用
      }
    },

    /** 插件的全部任务（清单声明在前，自建在后）。 */
    tasksOf(manifest: PluginManifest): PluginTaskInfo[] {
      const map = this.state[manifest.id] ?? {}
      const out: PluginTaskInfo[] = []
      for (const def of manifest.tasks ?? []) {
        out.push({ pluginId: manifest.id, def, source: 'manifest', state: map[def.id] ?? defaultState(def) })
      }
      for (const def of this.custom[manifest.id] ?? []) {
        out.push({ pluginId: manifest.id, def, source: 'custom', state: map[def.id] ?? defaultState(def) })
      }
      return out
    },

    find(manifest: PluginManifest, taskId: string): PluginTaskInfo | undefined {
      return this.tasksOf(manifest).find((t) => t.def.id === taskId)
    },

    /** 按已安装插件对齐运行状态：补齐新任务、清理已不存在的任务。 */
    async reconcile(manifests: PluginManifest[], now = Date.now()) {
      let changed = false
      const alive = new Set<string>()
      for (const m of manifests) {
        for (const info of this.tasksOf(m)) {
          alive.add(`${m.id}::${info.def.id}`)
          if (!this.state[m.id]) {
            this.state[m.id] = {}
            changed = true
          }
          if (!this.state[m.id][info.def.id]) {
            this.state[m.id][info.def.id] = {
              ...defaultState(info.def),
              nextRunAt: computeNextRun(info.def, undefined, now),
            }
            changed = true
          }
        }
      }
      for (const [pluginId, map] of Object.entries(this.state)) {
        for (const taskId of Object.keys(map)) {
          if (!alive.has(`${pluginId}::${taskId}`)) {
            delete map[taskId]
            changed = true
          }
        }
        if (!Object.keys(map).length) {
          delete this.state[pluginId]
          changed = true
        }
      }
      if (changed) await this.persistState()
    },

    /** 合并更新运行状态并持久化。 */
    async patchState(pluginId: string, taskId: string, patch: Partial<PluginTaskState>) {
      if (!this.state[pluginId]) this.state[pluginId] = {}
      const cur = this.state[pluginId][taskId] ?? { enabled: true, runs: 0 }
      this.state[pluginId][taskId] = { ...cur, ...patch }
      await this.persistState()
    },

    async setEnabled(pluginId: string, taskId: string, enabled: boolean) {
      await this.patchState(pluginId, taskId, { enabled })
    },

    /** 创建自建任务；id 需在插件内唯一，任务总数受上限约束。 */
    async create(manifest: PluginManifest, raw: unknown): Promise<PluginTaskDef> {
      const res = validateTaskDef(raw, 'task')
      if (!res.ok) throw new Error(res.error)
      const list = this.custom[manifest.id] ?? []
      const declared = manifest.tasks ?? []
      if (declared.some((t) => t.id === res.def.id) || list.some((t) => t.id === res.def.id)) {
        throw new Error(`任务 id 已存在：${res.def.id}`)
      }
      if (declared.length + list.length >= MAX_TASKS_PER_PLUGIN) {
        throw new Error(`任务总数不能超过 ${MAX_TASKS_PER_PLUGIN} 个`)
      }
      this.custom[manifest.id] = [...list, res.def]
      await this.persistCustom()
      await this.patchState(manifest.id, res.def.id, {
        enabled: res.def.enabled !== false,
        nextRunAt: computeNextRun(res.def, undefined, Date.now()),
        runs: 0,
      })
      return res.def
    },

    /** 更新任务：清单任务只允许启停；自建任务可改名称、调度、步骤与启停（id 不可改）。 */
    async update(manifest: PluginManifest, taskId: string, patch: unknown): Promise<PluginTaskInfo> {
      const info = this.find(manifest, taskId)
      if (!info) throw new Error(`任务不存在：${taskId}`)
      const p = patch && typeof patch === 'object' && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {}
      if (info.source === 'manifest') {
        if (p.enabled === undefined) throw new Error('清单声明的任务只允许修改 enabled，请在 manifest 中调整其它内容')
        if (typeof p.enabled !== 'boolean') throw new Error('参数 enabled 必须是布尔值')
        await this.patchState(manifest.id, taskId, { enabled: p.enabled })
        return this.find(manifest, taskId)!
      }
      const merged: Record<string, unknown> = { ...info.def }
      for (const key of ['name', 'schedule', 'steps', 'enabled'] as const) {
        if (p[key] !== undefined) merged[key] = p[key]
      }
      const res = validateTaskDef(merged, 'task')
      if (!res.ok) throw new Error(res.error)
      this.custom[manifest.id] = (this.custom[manifest.id] ?? []).map((t) => (t.id === taskId ? res.def : t))
      await this.persistCustom()
      const next: Partial<PluginTaskState> = {}
      if (typeof p.enabled === 'boolean') next.enabled = p.enabled
      if (p.schedule !== undefined) {
        // 调度方式变了：按新定义重新排期，视为尚未运行过
        next.lastRunAt = undefined
        next.nextRunAt = computeNextRun(res.def, undefined, Date.now())
      }
      await this.patchState(manifest.id, taskId, next)
      return this.find(manifest, taskId)!
    },

    /** 删除自建任务；清单声明的任务需在 manifest 中移除。 */
    async remove(manifest: PluginManifest, taskId: string) {
      const info = this.find(manifest, taskId)
      if (!info) throw new Error(`任务不存在：${taskId}`)
      if (info.source === 'manifest') throw new Error('清单声明的任务不能删除，请在 manifest 中移除')
      this.custom[manifest.id] = (this.custom[manifest.id] ?? []).filter((t) => t.id !== taskId)
      if (this.state[manifest.id]) delete this.state[manifest.id][taskId]
      await this.persistCustom()
      await this.persistState()
    },

    async appendLog(log: PluginTaskLog) {
      this.logs.unshift(log)
      if (this.logs.length > MAX_TASK_LOGS) this.logs.length = MAX_TASK_LOGS
      await this.persistLogs()
    },

    logsOf(pluginId: string, taskId?: string, limit = 50): PluginTaskLog[] {
      const max = Math.max(1, Math.min(MAX_TASK_LOGS, Math.round(limit) || 50))
      return this.logs.filter((l) => l.pluginId === pluginId && (!taskId || l.taskId === taskId)).slice(0, max)
    },
  },
})
