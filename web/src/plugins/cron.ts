/**
 * 5 段 cron 表达式解析与下次运行时间计算（本地时区，无第三方依赖）。
 *
 * 语法：分(0-59) 时(0-23) 日(1-31) 月(1-12) 周(0-6，0 与 7 均表示周日)。
 * 每段支持通配、单值、区间、区间或通配加步长（斜杠后跟数字）与逗号列表；仅支持数字，不支持英文名。
 * 日与周同时被限定（非通配）时按「或」匹配，与 Vixie cron 一致。
 */

export interface CronFields {
  minutes: number[]
  hours: number[]
  days: number[]
  months: number[]
  weekdays: number[]
  /** 日字段是否被限定（非 `*`） */
  domRestricted: boolean
  /** 周字段是否被限定（非 `*`） */
  dowRestricted: boolean
}

export type CronParse = { ok: true; fields: CronFields } | { ok: false; error: string }

interface FieldSpec {
  name: string
  min: number
  max: number
}

const SPECS: FieldSpec[] = [
  { name: '分', min: 0, max: 59 },
  { name: '时', min: 0, max: 23 },
  { name: '日', min: 1, max: 31 },
  { name: '月', min: 1, max: 12 },
  { name: '周', min: 0, max: 7 },
]

/** 最多向后找 5 年（含闰年），超过视为无下次运行。 */
const MAX_SEARCH_DAYS = 366 * 5

function parseField(text: string, spec: FieldSpec): number[] {
  const out = new Set<number>()
  for (const part of text.split(',')) {
    const piece = part.trim()
    if (!piece) throw new Error(`${spec.name}字段存在空项：${text}`)
    const [rangeText, stepText, ...rest] = piece.split('/')
    if (rest.length) throw new Error(`${spec.name}字段格式不合法：${piece}`)
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1) throw new Error(`${spec.name}字段步长必须是不小于 1 的整数：${piece}`)

    let from: number
    let to: number
    if (rangeText === '*') {
      from = spec.min
      to = spec.max
    } else {
      const m = /^(\d+)(?:-(\d+))?$/.exec(rangeText)
      if (!m) throw new Error(`${spec.name}字段格式不合法：${piece}`)
      from = Number(m[1])
      to = m[2] === undefined ? (stepText === undefined ? from : spec.max) : Number(m[2])
    }
    if (from < spec.min || to > spec.max || from > to) {
      throw new Error(`${spec.name}字段超出范围（${spec.min}-${spec.max}）：${piece}`)
    }
    for (let v = from; v <= to; v += step) out.add(v)
  }
  if (!out.size) throw new Error(`${spec.name}字段不能为空`)
  return [...out].sort((a, b) => a - b)
}

/** 解析 5 段 cron 表达式；失败时返回中文错误，不抛异常。 */
export function parseCron(expr: string): CronParse {
  const parts = String(expr ?? '').trim().split(/\s+/)
  if (parts.length !== 5) return { ok: false, error: 'cron 必须是 5 段：分 时 日 月 周' }
  try {
    const [minutes, hours, days, months, rawWeekdays] = parts.map((p, i) => parseField(p, SPECS[i]))
    const weekdays = [...new Set(rawWeekdays.map((d) => (d === 7 ? 0 : d)))].sort((a, b) => a - b)
    return {
      ok: true,
      fields: {
        minutes,
        hours,
        days,
        months,
        weekdays,
        domRestricted: parts[2].trim() !== '*',
        dowRestricted: parts[4].trim() !== '*',
      },
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

function dayMatches(date: Date, f: CronFields): boolean {
  const dom = f.days.includes(date.getDate())
  const dow = f.weekdays.includes(date.getDay())
  if (f.domRestricted && f.dowRestricted) return dom || dow
  if (f.domRestricted) return dom
  if (f.dowRestricted) return dow
  return true
}

/**
 * 计算严格晚于 from 的下一次运行时间（秒与毫秒归零）；5 年内没有匹配时返回 null。
 */
export function nextCronRun(fields: CronFields, from: Date): Date | null {
  const start = new Date(from.getTime())
  start.setSeconds(0, 0)
  start.setMinutes(start.getMinutes() + 1)

  const cursor = new Date(start.getTime())
  cursor.setHours(0, 0, 0, 0)
  for (let i = 0; i <= MAX_SEARCH_DAYS; i++) {
    if (fields.months.includes(cursor.getMonth() + 1) && dayMatches(cursor, fields)) {
      for (const h of fields.hours) {
        for (const m of fields.minutes) {
          const cand = new Date(cursor.getTime())
          cand.setHours(h, m, 0, 0)
          if (cand.getTime() >= start.getTime()) return cand
        }
      }
    }
    cursor.setDate(cursor.getDate() + 1)
    cursor.setHours(0, 0, 0, 0)
  }
  return null
}
