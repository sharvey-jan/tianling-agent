/**
 * 后台任务定义的校验与排期计算（纯函数，无宿主依赖）。
 * manifest 校验（validate.ts）与运行时创建（tasks store）共用同一套规则。
 */
import { nextCronRun, parseCron } from './cron'
import { PLUGIN_TASK_STEP_TYPES, type PluginTaskDef, type PluginTaskSchedule, type PluginTaskStep } from './types'

export const TASK_ID_RE = /^[a-zA-Z0-9_-]{1,40}$/
export const MAX_TASKS_PER_PLUGIN = 20
export const MAX_TASK_STEPS = 20
export const MIN_EVERY_MS = 10_000
export const MAX_EVERY_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_TASK_HEADERS = 30
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const

export type TaskDefValidation = { ok: true; def: PluginTaskDef } | { ok: false; error: string }

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function fail(msg: string): never {
  throw new Error(msg)
}

function needString(v: unknown, path: string, allowEmpty = false): string {
  if (typeof v !== 'string') fail(`${path} 必须是字符串`)
  if (!allowEmpty && !v.trim()) fail(`${path} 不能为空`)
  return v
}

function validateSchedule(raw: unknown, path: string): PluginTaskSchedule {
  if (!isRecord(raw)) fail(`${path} 必须是对象（cron / everyMs / at 三选一）`)
  const keys = (['cron', 'everyMs', 'at'] as const).filter((k) => raw[k] !== undefined)
  if (keys.length !== 1) fail(`${path} 必须且只能指定 cron / everyMs / at 之一`)
  const key = keys[0]
  if (key === 'cron') {
    const cron = needString(raw.cron, `${path}.cron`)
    const parsed = parseCron(cron)
    if (!parsed.ok) fail(`${path}.cron 不合法：${parsed.error}`)
    return { cron }
  }
  if (key === 'everyMs') {
    const everyMs = raw.everyMs
    if (typeof everyMs !== 'number' || !Number.isFinite(everyMs)) fail(`${path}.everyMs 必须是数字`)
    if (everyMs < MIN_EVERY_MS) fail(`${path}.everyMs 不能小于 ${MIN_EVERY_MS} 毫秒`)
    if (everyMs > MAX_EVERY_MS) fail(`${path}.everyMs 不能大于 30 天`)
    return { everyMs }
  }
  const at = needString(raw.at, `${path}.at`)
  if (!Number.isFinite(Date.parse(at))) fail(`${path}.at 不是可解析的时间`)
  return { at }
}

function validateStep(raw: unknown, path: string, usedIds: Set<string>): PluginTaskStep {
  if (!isRecord(raw)) fail(`${path} 必须是对象`)
  if (typeof raw.type !== 'string' || !(PLUGIN_TASK_STEP_TYPES as readonly string[]).includes(raw.type)) {
    fail(`${path}.type 不支持的步骤类型：${String(raw.type)}`)
  }
  const type = raw.type as PluginTaskStep['type']
  let id: string | undefined
  if (raw.id !== undefined) {
    id = needString(raw.id, `${path}.id`)
    if (!TASK_ID_RE.test(id)) fail(`${path}.id 只能包含字母、数字、下划线或连字符（1-40 位）`)
    if (usedIds.has(id)) fail(`${path}.id 与同任务内的其它步骤重复：${id}`)
    usedIds.add(id)
  }
  const base = id ? { id } : {}
  switch (type) {
    case 'http': {
      const step: Extract<PluginTaskStep, { type: 'http' }> = {
        ...base,
        type: 'http',
        url: needString(raw.url, `${path}.url`),
      }
      if (raw.method !== undefined) {
        const method = needString(raw.method, `${path}.method`).toUpperCase()
        if (!(HTTP_METHODS as readonly string[]).includes(method)) fail(`${path}.method 不支持：${method}`)
        step.method = method
      }
      if (raw.headers !== undefined) {
        if (!isRecord(raw.headers)) fail(`${path}.headers 必须是对象`)
        const entries = Object.entries(raw.headers)
        if (entries.length > MAX_TASK_HEADERS) fail(`${path}.headers 不能超过 ${MAX_TASK_HEADERS} 项`)
        const headers: Record<string, string> = {}
        for (const [k, v] of entries) {
          if (typeof v !== 'string') fail(`${path}.headers.${k} 必须是字符串`)
          headers[k] = v
        }
        step.headers = headers
      }
      if (raw.body !== undefined) step.body = needString(raw.body, `${path}.body`, true)
      return step
    }
    case 'notify':
      return { ...base, type: 'notify', message: needString(raw.message, `${path}.message`) }
    case 'chat.insert':
      return { ...base, type: 'chat.insert', text: needString(raw.text, `${path}.text`) }
    case 'chat.send':
      return { ...base, type: 'chat.send', text: needString(raw.text, `${path}.text`) }
    case 'storage.set':
      return {
        ...base,
        type: 'storage.set',
        key: needString(raw.key, `${path}.key`),
        value: needString(raw.value, `${path}.value`, true),
      }
    case 'fs.read':
      return { ...base, type: 'fs.read', path: needString(raw.path, `${path}.path`) }
    case 'fs.write':
      return {
        ...base,
        type: 'fs.write',
        path: needString(raw.path, `${path}.path`),
        content: needString(raw.content, `${path}.content`, true),
      }
    case 'kb.ingest':
      return {
        ...base,
        type: 'kb.ingest',
        title: needString(raw.title, `${path}.title`),
        text: needString(raw.text, `${path}.text`, true),
      }
    default: {
      const never: never = type
      fail(`${path}.type 不支持的步骤类型：${String(never)}`)
    }
  }
}

/** 校验任务定义并返回规范化后的副本（只保留已知字段）；失败返回中文错误，不抛异常。 */
export function validateTaskDef(raw: unknown, path = 'task'): TaskDefValidation {
  try {
    if (!isRecord(raw)) return { ok: false, error: `${path} 必须是对象` }
    const id = needString(raw.id, `${path}.id`)
    if (!TASK_ID_RE.test(id)) return { ok: false, error: `${path}.id 只能包含字母、数字、下划线或连字符（1-40 位）` }
    const name = needString(raw.name, `${path}.name`).trim()
    const schedule = validateSchedule(raw.schedule, `${path}.schedule`)
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') fail(`${path}.enabled 必须是布尔值`)
    if (!Array.isArray(raw.steps) || !raw.steps.length) fail(`${path}.steps 必须是非空数组`)
    if (raw.steps.length > MAX_TASK_STEPS) fail(`${path}.steps 不能超过 ${MAX_TASK_STEPS} 步`)
    const usedIds = new Set<string>()
    const steps = raw.steps.map((s, i) => validateStep(s, `${path}.steps[${i}]`, usedIds))
    const def: PluginTaskDef = { id, name, schedule, steps }
    if (raw.enabled !== undefined) def.enabled = raw.enabled as boolean
    return { ok: true, def }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 计算下一次运行时间戳；没有后续运行时返回 undefined。
 * - cron：从 now 之后的下一次匹配
 * - everyMs：上次运行（或首次排期时的 now）加上间隔；落后于 now 时顺延一个间隔
 * - at：一次性任务，仅在从未运行过时排期
 */
export function computeNextRun(def: PluginTaskDef, lastRunAt: number | undefined, now: number): number | undefined {
  const s = def.schedule
  if ('cron' in s) {
    const parsed = parseCron(s.cron)
    if (!parsed.ok) return undefined
    return nextCronRun(parsed.fields, new Date(now))?.getTime()
  }
  if ('everyMs' in s) {
    const next = (lastRunAt ?? now) + s.everyMs
    return next > now ? next : now + s.everyMs
  }
  const at = Date.parse(s.at)
  if (!Number.isFinite(at)) return undefined
  return lastRunAt === undefined ? at : undefined
}

/** 任务列表里展示用的调度说明。 */
export function describeSchedule(def: PluginTaskDef): string {
  const s = def.schedule
  if ('cron' in s) return `cron：${s.cron}`
  if ('everyMs' in s) {
    const ms = s.everyMs
    if (ms % 86_400_000 === 0) return `每 ${ms / 86_400_000} 天`
    if (ms % 3_600_000 === 0) return `每 ${ms / 3_600_000} 小时`
    if (ms % 60_000 === 0) return `每 ${ms / 60_000} 分钟`
    return `每 ${Math.round(ms / 1000)} 秒`
  }
  return `一次性：${s.at}`
}
