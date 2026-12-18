/**
 * 插件后台任务调度器（渲染进程，web 与桌面通用）：
 * - 单一定时器轮询，到期任务交给宿主执行；插件界面关闭也能跑
 * - 启动时补跑错过的任务（超过 24 小时直接跳过并记日志）；窗口重新可见时再检查一次
 * - 步骤复用 callBridge，沿用 manifest 权限校验；某步失败即终止并写入运行日志
 */
import { usePluginStore } from '../stores/plugins'
import { useTaskStore, type PluginTaskLog, type PluginTaskLogStep } from '../stores/tasks'
import { callBridge } from './bridge'
import { computeNextRun } from './taskdef'
import { renderTaskVars, taskBuiltinVars } from './template'
import type { PluginManifest, PluginTaskStep } from './types'

const TICK_MS = 15_000
/** 错过超过这个时长的任务不再补跑，只记一条跳过日志。 */
const CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000
/** 落后超过两个轮询周期视为「补跑」而非按时执行。 */
const LATE_THRESHOLD_MS = TICK_MS * 2
const MAX_STEP_OUTPUT = 500

let timer: ReturnType<typeof setInterval> | null = null
let ticking = false
const running = new Set<string>()

const taskKey = (pluginId: string, taskId: string) => `${pluginId}::${taskId}`

export function isTaskRunning(pluginId: string, taskId: string): boolean {
  return running.has(taskKey(pluginId, taskId))
}

/** 执行单个步骤并返回可被后续步骤引用的输出（字符串）。 */
async function execStep(manifest: PluginManifest, step: PluginTaskStep, vars: Record<string, string>): Promise<string> {
  const r = (s: string) => renderTaskVars(s, vars)
  switch (step.type) {
    case 'http': {
      const headers = step.headers
        ? Object.fromEntries(Object.entries(step.headers).map(([k, v]) => [k, r(v)]))
        : undefined
      const res = (await callBridge(manifest, 'net.fetch', {
        url: r(step.url),
        method: step.method,
        headers,
        body: step.body === undefined ? undefined : r(step.body),
      })) as { body?: string }
      return String(res?.body ?? '')
    }
    case 'notify':
      await callBridge(manifest, 'notify', { message: r(step.message) })
      return ''
    case 'chat.insert':
      await callBridge(manifest, 'chat.insert', { text: r(step.text) })
      return ''
    case 'chat.send':
      await callBridge(manifest, 'chat.send', { text: r(step.text) })
      return ''
    case 'storage.set':
      await callBridge(manifest, 'storage.set', { key: step.key, value: r(step.value) })
      return ''
    case 'fs.read': {
      const res = (await callBridge(manifest, 'fs.read', { path: r(step.path) })) as { content?: string }
      return String(res?.content ?? '')
    }
    case 'fs.write':
      await callBridge(manifest, 'fs.write', { path: r(step.path), content: r(step.content) })
      return ''
    case 'kb.ingest':
      await callBridge(manifest, 'kb.ingest', { title: r(step.title), text: r(step.text) })
      return ''
    default: {
      const never: never = step
      throw new Error(`不支持的任务步骤：${JSON.stringify(never)}`)
    }
  }
}

/**
 * 立即执行一次任务并写入运行日志、更新排期。
 * 任务不存在或正在运行时抛错；步骤失败不抛错，错误记录在返回的日志里。
 */
export async function runTask(
  pluginId: string,
  taskId: string,
  trigger: PluginTaskLog['trigger'],
): Promise<PluginTaskLog> {
  const entry = usePluginStore().items.find((e) => e.manifest.id === pluginId)
  if (!entry) throw new Error(`插件不存在：${pluginId}`)
  const manifest = entry.manifest
  const tasks = useTaskStore()
  await tasks.load()
  const info = tasks.find(manifest, taskId)
  if (!info) throw new Error(`任务不存在：${taskId}`)
  const key = taskKey(pluginId, taskId)
  if (running.has(key)) throw new Error('任务正在运行')

  running.add(key)
  const startedAt = Date.now()
  const vars = taskBuiltinVars(startedAt)
  const steps: PluginTaskLogStep[] = []
  let error: string | undefined
  try {
    for (const step of info.def.steps) {
      try {
        const out = await execStep(manifest, step, vars)
        if (step.id) vars[step.id] = out
        const log: PluginTaskLogStep = { type: step.type, ok: true }
        if (step.id) log.id = step.id
        if (out) log.output = out.slice(0, MAX_STEP_OUTPUT)
        steps.push(log)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        error = `步骤 ${step.id ?? step.type} 失败：${msg}`
        const log: PluginTaskLogStep = { type: step.type, ok: false, error: msg }
        if (step.id) log.id = step.id
        steps.push(log)
        break
      }
    }
  } finally {
    running.delete(key)
  }

  const finishedAt = Date.now()
  const log: PluginTaskLog = {
    pluginId,
    taskId,
    taskName: info.def.name,
    trigger,
    startedAt,
    finishedAt,
    ok: !error,
    steps,
  }
  if (error) log.error = error
  await tasks.appendLog(log)
  await tasks.patchState(pluginId, taskId, {
    lastRunAt: startedAt,
    lastStatus: error ? 'error' : 'ok',
    lastError: error,
    runs: (info.state.runs || 0) + 1,
    nextRunAt: computeNextRun(info.def, startedAt, finishedAt),
  })
  return log
}

/** 检查所有到期任务并执行；同一时刻只跑一轮。 */
export async function tick(): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    const plugins = usePluginStore()
    const tasks = useTaskStore()
    await plugins.load()
    await tasks.load()
    await tasks.reconcile(plugins.items.map((e) => e.manifest))

    const now = Date.now()
    for (const entry of plugins.enabledItems) {
      const manifest = entry.manifest
      if (!manifest.permissions.includes('tasks')) continue
      for (const info of tasks.tasksOf(manifest)) {
        if (!info.state.enabled) continue
        const taskId = info.def.id
        if (running.has(taskKey(manifest.id, taskId))) continue
        let next = info.state.nextRunAt
        if (next === undefined) {
          next = computeNextRun(info.def, info.state.lastRunAt, now)
          if (next === undefined) continue
          await tasks.patchState(manifest.id, taskId, { nextRunAt: next })
        }
        if (next > now) continue

        const late = now - next
        if (late > CATCHUP_WINDOW_MS) {
          const nextRunAt = computeNextRun(info.def, now, now)
          const reason = '错过超过 24 小时，已跳过'
          await tasks.patchState(manifest.id, taskId, {
            lastRunAt: now,
            lastStatus: 'skipped',
            lastError: reason,
            nextRunAt,
          })
          await tasks.appendLog({
            pluginId: manifest.id,
            taskId,
            taskName: info.def.name,
            trigger: 'catchup',
            startedAt: now,
            finishedAt: now,
            ok: false,
            error: reason,
            steps: [],
          })
          continue
        }
        try {
          await runTask(manifest.id, taskId, late > LATE_THRESHOLD_MS ? 'catchup' : 'schedule')
        } catch {
          // 运行失败已写入日志；单个任务出错不中断其它任务
        }
      }
    }
  } finally {
    ticking = false
  }
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') void tick()
}

/** 启动调度（幂等）：立即检查一次错过的任务，之后按 TICK_MS 轮询。 */
export function startScheduler(): void {
  if (timer) return
  timer = setInterval(() => void tick(), TICK_MS)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
  void tick()
}

export function stopScheduler(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
}
