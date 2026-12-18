import { describe, expect, it } from 'vitest'
import { nextCronRun, parseCron } from '../src/plugins/cron'
import { computeNextRun, describeSchedule, validateTaskDef } from '../src/plugins/taskdef'
import type { PluginTaskDef } from '../src/plugins/types'

const fields = (expr: string) => {
  const res = parseCron(expr)
  if (!res.ok) throw new Error(res.error)
  return res.fields
}

const errorOf = (raw: unknown) => {
  const res = validateTaskDef(raw)
  return res.ok ? '' : res.error
}

describe('parseCron', () => {
  it('解析通配、单值、区间、步长与列表', () => {
    expect(fields('* * * * *').minutes).toHaveLength(60)
    expect(fields('0 9 * * *').hours).toEqual([9])
    expect(fields('0,15,30,45 * * * *').minutes).toEqual([0, 15, 30, 45])
    expect(fields('*/15 * * * *').minutes).toEqual([0, 15, 30, 45])
    expect(fields('0 9-17 * * 1-5').hours).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect(fields('0-30/10 * * * *').minutes).toEqual([0, 10, 20, 30])
    expect(fields('0 0 1 1 *').months).toEqual([1])
  })

  it('周日 0 与 7 等价', () => {
    expect(fields('0 0 * * 7').weekdays).toEqual([0])
    expect(fields('0 0 * * 0,7').weekdays).toEqual([0])
    expect(fields('0 0 * * 5-7').weekdays).toEqual([0, 5, 6])
  })

  it('标记日 / 周是否被限定', () => {
    const f = fields('0 9 * * 1-5')
    expect(f.domRestricted).toBe(false)
    expect(f.dowRestricted).toBe(true)
    const g = fields('0 9 1 * *')
    expect(g.domRestricted).toBe(true)
    expect(g.dowRestricted).toBe(false)
  })

  it('拒绝段数不对、越界、非法步长与空项', () => {
    expect(parseCron('* * * *').ok).toBe(false)
    expect(parseCron('* * * * * *').ok).toBe(false)
    expect(parseCron('60 * * * *').ok).toBe(false)
    expect(parseCron('* 24 * * *').ok).toBe(false)
    expect(parseCron('* * 0 * *').ok).toBe(false)
    expect(parseCron('* * * 13 *').ok).toBe(false)
    expect(parseCron('* * * * 8').ok).toBe(false)
    expect(parseCron('*/0 * * * *').ok).toBe(false)
    expect(parseCron('5-1 * * * *').ok).toBe(false)
    expect(parseCron('1,,2 * * * *').ok).toBe(false)
    expect(parseCron('MON * * * *').ok).toBe(false)
    expect(parseCron('').ok).toBe(false)
  })
})

describe('nextCronRun', () => {
  it('当天稍后的时间点', () => {
    const from = new Date(2026, 0, 1, 9, 0, 0)
    expect(nextCronRun(fields('30 9 * * *'), from)).toEqual(new Date(2026, 0, 1, 9, 30, 0))
  })

  it('严格晚于当前分钟：刚好到点则顺延到下一个周期', () => {
    const from = new Date(2026, 0, 1, 9, 30, 0)
    expect(nextCronRun(fields('30 9 * * *'), from)).toEqual(new Date(2026, 0, 2, 9, 30, 0))
    expect(nextCronRun(fields('30 9 * * *'), new Date(2026, 0, 1, 9, 30, 30))).toEqual(new Date(2026, 0, 2, 9, 30, 0))
  })

  it('每 15 分钟', () => {
    const from = new Date(2026, 0, 1, 9, 7, 0)
    expect(nextCronRun(fields('*/15 * * * *'), from)).toEqual(new Date(2026, 0, 1, 9, 15, 0))
  })

  it('工作日：周六顺延到下周一', () => {
    // 2026-01-03 是周六，2026-01-05 是周一
    const from = new Date(2026, 0, 3, 12, 0, 0)
    expect(nextCronRun(fields('0 9 * * 1-5'), from)).toEqual(new Date(2026, 0, 5, 9, 0, 0))
  })

  it('日与周同时限定时按「或」匹配', () => {
    // 2026-01-02 是周五：1 号已过，下一次是周一 1 月 5 日
    const from = new Date(2026, 0, 2, 0, 0, 0)
    expect(nextCronRun(fields('0 0 1 * 1'), from)).toEqual(new Date(2026, 0, 5, 0, 0, 0))
  })

  it('只在闰年匹配 2 月 29 日', () => {
    const from = new Date(2026, 2, 1, 0, 0, 0)
    expect(nextCronRun(fields('0 0 29 2 *'), from)).toEqual(new Date(2028, 1, 29, 0, 0, 0))
  })

  it('永不匹配时返回 null', () => {
    expect(nextCronRun(fields('0 0 30 2 *'), new Date(2026, 0, 1))).toBeNull()
  })
})

describe('validateTaskDef', () => {
  const task = () => ({
    id: 'daily',
    name: '每日提醒',
    schedule: { cron: '30 9 * * *' },
    steps: [{ id: 'r', type: 'http', url: 'https://example.com/a', method: 'get', headers: { 'X-A': '1' }, body: '' }],
    extra: 'ignored',
  })

  it('合法定义通过并只保留已知字段', () => {
    const res = validateTaskDef(task())
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.def).toEqual({
      id: 'daily',
      name: '每日提醒',
      schedule: { cron: '30 9 * * *' },
      steps: [{ id: 'r', type: 'http', url: 'https://example.com/a', method: 'GET', headers: { 'X-A': '1' }, body: '' }],
    })
    expect('extra' in res.def).toBe(false)
  })

  it('各类步骤按类型校验必填字段', () => {
    const ok = validateTaskDef({
      id: 't',
      name: 't',
      schedule: { everyMs: 60_000 },
      steps: [
        { type: 'notify', message: 'hi' },
        { type: 'chat.insert', text: 'a' },
        { type: 'chat.send', text: 'b' },
        { type: 'storage.set', key: 'k', value: '' },
        { type: 'fs.read', path: 'a.txt' },
        { type: 'fs.write', path: 'a.txt', content: '' },
        { type: 'kb.ingest', title: 't', text: '' },
      ],
    })
    expect(ok.ok).toBe(true)
    expect(errorOf({ ...task(), steps: [{ type: 'http' }] })).toContain('url')
    expect(errorOf({ ...task(), steps: [{ type: 'notify' }] })).toContain('message')
    expect(errorOf({ ...task(), steps: [{ type: 'storage.set', key: 'k' }] })).toContain('value')
    expect(errorOf({ ...task(), steps: [{ type: 'fs.write', path: 'a', content: 1 }] })).toContain('content')
  })

  it('拒绝非法 id、调度、步骤与重复步骤 id', () => {
    expect(errorOf({ ...task(), id: 'bad id' })).toContain('id')
    expect(errorOf({ ...task(), name: '  ' })).toContain('name')
    expect(errorOf({ ...task(), schedule: { cron: '30 9 * * *', everyMs: 1000 } })).toContain('只能指定')
    expect(errorOf({ ...task(), schedule: {} })).toContain('只能指定')
    expect(errorOf({ ...task(), schedule: { everyMs: 1000 } })).toContain('不能小于')
    expect(errorOf({ ...task(), schedule: { everyMs: 31 * 24 * 3600 * 1000 } })).toContain('30 天')
    expect(errorOf({ ...task(), schedule: { at: 'not a date' } })).toContain('时间')
    expect(errorOf({ ...task(), steps: [] })).toContain('steps')
    expect(errorOf({ ...task(), steps: [{ type: 'shell', cmd: 'x' }] })).toContain('不支持的步骤类型')
    expect(
      errorOf({
        ...task(),
        steps: [{ id: 's', type: 'notify', message: 'a' }, { id: 's', type: 'notify', message: 'b' }],
      }),
    ).toContain('重复')
    expect(errorOf({ ...task(), enabled: 'yes' })).toContain('enabled')
    expect(errorOf(null)).toContain('必须是对象')
  })

  it('步骤数量与请求头上限', () => {
    const steps = Array.from({ length: 21 }, () => ({ type: 'notify', message: 'x' }))
    expect(errorOf({ ...task(), steps })).toContain('20')
    const headers = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`X-${i}`, 'v']))
    expect(errorOf({ ...task(), steps: [{ type: 'http', url: 'https://a.com', headers }] })).toContain('headers')
  })
})

describe('computeNextRun / describeSchedule', () => {
  const def = (schedule: PluginTaskDef['schedule']): PluginTaskDef => ({
    id: 't',
    name: 't',
    schedule,
    steps: [{ type: 'notify', message: 'x' }],
  })
  const now = new Date(2026, 0, 1, 9, 0, 0).getTime()

  it('cron 取 now 之后的下一次', () => {
    expect(computeNextRun(def({ cron: '30 9 * * *' }), undefined, now)).toBe(new Date(2026, 0, 1, 9, 30, 0).getTime())
  })

  it('固定间隔：首次从 now 起算，运行后按上次运行时间顺延，落后时再顺延一个间隔', () => {
    expect(computeNextRun(def({ everyMs: 60_000 }), undefined, now)).toBe(now + 60_000)
    expect(computeNextRun(def({ everyMs: 60_000 }), now - 10_000, now)).toBe(now + 50_000)
    expect(computeNextRun(def({ everyMs: 60_000 }), now - 90_000, now)).toBe(now + 60_000)
  })

  it('一次性任务只在未运行时排期', () => {
    const at = new Date(2026, 0, 1, 10, 0, 0).getTime()
    expect(computeNextRun(def({ at: '2026-01-01T10:00:00' }), undefined, now)).toBe(at)
    expect(computeNextRun(def({ at: '2026-01-01T10:00:00' }), now, now)).toBeUndefined()
  })

  it('非法 cron 没有下次运行', () => {
    expect(computeNextRun(def({ cron: 'bad' }), undefined, now)).toBeUndefined()
  })

  it('调度说明文案', () => {
    expect(describeSchedule(def({ cron: '30 9 * * *' }))).toContain('30 9 * * *')
    expect(describeSchedule(def({ everyMs: 60_000 }))).toBe('每 1 分钟')
    expect(describeSchedule(def({ everyMs: 3_600_000 }))).toBe('每 1 小时')
    expect(describeSchedule(def({ everyMs: 86_400_000 }))).toBe('每 1 天')
    expect(describeSchedule(def({ everyMs: 15_000 }))).toBe('每 15 秒')
    expect(describeSchedule(def({ at: '2026-01-01T10:00:00' }))).toContain('一次性')
  })
})
