import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { PluginManifest, PluginTaskDef, PluginTaskStep } from '../src/plugins/types'

const { kv } = vi.hoisted(() => ({ kv: new Map<string, string>() }))

vi.mock('../src/wasm/idb', () => ({
  kvGet: async (k: string) => kv.get(k) ?? null,
  kvSet: async (k: string, v: string) => {
    kv.set(k, v)
  },
  kvDel: async (k: string) => {
    kv.delete(k)
  },
}))

vi.mock('../src/plugins/net', () => ({
  pluginFetch: vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: {},
    body: 'HELLO',
    finalUrl: 'https://example.com/a',
  })),
}))

import { pluginFetch } from '../src/plugins/net'
import { isTaskRunning, runTask, tick } from '../src/plugins/scheduler'
import { usePluginStore } from '../src/stores/plugins'
import { useTaskStore } from '../src/stores/tasks'

const T0 = new Date(2026, 0, 5, 9, 0, 0)
const at = (h: number, m: number, day = 5) => new Date(2026, 0, day, h, m, 0)

const manifest = (over: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'demo.tasks',
  name: '任务演示',
  version: '1.0.0',
  description: '用于测试的插件',
  permissions: ['tasks', 'storage', 'notify', 'net'],
  contributes: { composerActions: [{ id: 'a', label: '按钮', action: { type: 'notify', message: 'x' } }] },
  ...over,
})

const storageStep = (key: string, value: string): PluginTaskStep => ({ type: 'storage.set', key, value })

const task = (over: Partial<PluginTaskDef> = {}): PluginTaskDef => ({
  id: 't1',
  name: '任务一',
  schedule: { cron: '* * * * *' },
  steps: [storageStep('ran', '{{datetime}}')],
  ...over,
})

async function setup(m: PluginManifest = manifest(), enabled = true) {
  const plugins = usePluginStore()
  plugins.loaded = true
  plugins.items = [{ manifest: m, enabled, installedAt: 0 }]
  const tasks = useTaskStore()
  await tasks.load()
  return { plugins, tasks }
}

const stored = (key: string) => kv.get(`plugin:demo.tasks:${key}`)

beforeEach(() => {
  kv.clear()
  vi.mocked(pluginFetch).mockClear()
  setActivePinia(createPinia())
  vi.useFakeTimers()
  vi.setSystemTime(T0)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('后台任务调度', () => {
  it('到期任务按时执行并写入日志、排下一次', async () => {
    const m = manifest({ tasks: [task()] })
    const { tasks } = await setup(m)
    await tick()
    expect(stored('ran')).toBeUndefined()

    vi.setSystemTime(at(9, 1, 5))
    await tick()
    expect(stored('ran')).toBe('2026-01-05 09:01')
    const info = tasks.find(m, 't1')!
    expect(info.state.lastStatus).toBe('ok')
    expect(info.state.runs).toBe(1)
    expect(info.state.nextRunAt).toBe(at(9, 2).getTime())
    expect(tasks.logs[0]).toMatchObject({ taskId: 't1', trigger: 'schedule', ok: true })
    expect(tasks.logs[0].steps[0]).toMatchObject({ type: 'storage.set', ok: true })
  })

  it('错过的任务在 24 小时内补跑', async () => {
    const { tasks } = await setup(manifest({ tasks: [task()] }))
    await tick()
    vi.setSystemTime(at(9, 5))
    await tick()
    expect(stored('ran')).toBe('2026-01-05 09:05')
    expect(tasks.logs[0].trigger).toBe('catchup')
  })

  it('错过超过 24 小时的任务跳过并记日志', async () => {
    const m = manifest({ tasks: [task()] })
    const { tasks } = await setup(m)
    await tick()
    vi.setSystemTime(at(10, 5, 6))
    await tick()
    expect(stored('ran')).toBeUndefined()
    expect(tasks.logs[0]).toMatchObject({ ok: false, trigger: 'catchup', steps: [] })
    expect(tasks.logs[0].error).toContain('24 小时')
    const info = tasks.find(m, 't1')!
    expect(info.state.lastStatus).toBe('skipped')
    expect(info.state.nextRunAt).toBe(at(10, 6, 6).getTime())
  })

  it('一次性任务只执行一次', async () => {
    const m = manifest({ tasks: [task({ schedule: { at: '2026-01-05T09:00:30' }, steps: [storageStep('once', 'x')] })] })
    const { tasks } = await setup(m)
    await tick()
    expect(stored('once')).toBeUndefined()

    vi.setSystemTime(new Date(2026, 0, 5, 9, 0, 35))
    await tick()
    expect(stored('once')).toBe('x')

    vi.setSystemTime(at(9, 2))
    await tick()
    const info = tasks.find(m, 't1')!
    expect(info.state.runs).toBe(1)
    expect(info.state.nextRunAt).toBeUndefined()
  })

  it('步骤失败即终止，后续步骤不执行', async () => {
    const steps: PluginTaskStep[] = [
      storageStep('a', '1'),
      { type: 'fs.read', path: 'x.txt' },
      storageStep('b', '2'),
    ]
    const m = manifest({ tasks: [task({ steps })] })
    const { tasks } = await setup(m)
    await tick()
    vi.setSystemTime(at(9, 1, 5))
    await tick()
    expect(stored('a')).toBe('1')
    expect(stored('b')).toBeUndefined()
    const log = tasks.logs[0]
    expect(log.ok).toBe(false)
    expect(log.steps).toHaveLength(2)
    expect(log.error).toContain('步骤')
    expect(log.steps[1].error).toContain('fs:read')
    expect(tasks.find(m, 't1')!.state.lastStatus).toBe('error')
  })

  it('带 id 的步骤输出可供后续步骤引用', async () => {
    const steps: PluginTaskStep[] = [
      { id: 'r', type: 'http', url: 'https://example.com/{{date}}' },
      storageStep('out', '{{r}}-{{date}}'),
    ]
    await setup(manifest({ tasks: [task({ steps })] }))
    await tick()
    vi.setSystemTime(at(9, 1, 5))
    await tick()
    expect(vi.mocked(pluginFetch)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(pluginFetch).mock.calls[0][1]).toMatchObject({ url: 'https://example.com/2026-01-05' })
    expect(stored('out')).toBe('HELLO-2026-01-05')
  })

  it('停用的任务、停用的插件与缺少 tasks 权限的插件都不执行', async () => {
    const { tasks } = await setup(manifest({ tasks: [task()] }))
    await tasks.setEnabled('demo.tasks', 't1', false)
    await tick()
    vi.setSystemTime(at(9, 1, 5))
    await tick()
    expect(stored('ran')).toBeUndefined()

    setActivePinia(createPinia())
    await setup(manifest({ tasks: [task()] }), false)
    await tick()
    expect(stored('ran')).toBeUndefined()

    setActivePinia(createPinia())
    await setup(manifest({ permissions: ['storage', 'notify'], tasks: [task()] }))
    await tick()
    expect(stored('ran')).toBeUndefined()
  })

  it('手动运行：写日志并排期，任务或插件不存在时抛错', async () => {
    const m = manifest({ tasks: [task()] })
    const { tasks } = await setup(m)
    const log = await runTask('demo.tasks', 't1', 'manual')
    expect(log).toMatchObject({ trigger: 'manual', ok: true })
    expect(stored('ran')).toBe('2026-01-05 09:00')
    expect(tasks.find(m, 't1')!.state.runs).toBe(1)
    await expect(runTask('demo.tasks', 'nope', 'manual')).rejects.toThrow('任务不存在')
    await expect(runTask('demo.other', 't1', 'manual')).rejects.toThrow('插件不存在')
  })

  it('同一任务运行中不可重入', async () => {
    vi.useRealTimers()
    let release: ((v: unknown) => void) | undefined
    vi.mocked(pluginFetch).mockImplementationOnce(
      () => new Promise((resolve) => {
        release = resolve
      }) as never,
    )
    await setup(manifest({ tasks: [task({ steps: [{ type: 'http', url: 'https://example.com/a' }] })] }))
    const first = runTask('demo.tasks', 't1', 'manual')
    await new Promise((r) => setTimeout(r, 0))
    expect(isTaskRunning('demo.tasks', 't1')).toBe(true)
    await expect(runTask('demo.tasks', 't1', 'manual')).rejects.toThrow('任务正在运行')
    release?.({ ok: true, status: 200, statusText: 'OK', headers: {}, body: 'done', finalUrl: 'https://example.com/a' })
    expect((await first).ok).toBe(true)
    expect(isTaskRunning('demo.tasks', 't1')).toBe(false)
  })

  it('状态与日志持久化，重新加载后保留', async () => {
    await setup(manifest({ tasks: [task()] }))
    await tick()
    vi.setSystemTime(at(9, 1, 5))
    await tick()
    expect(kv.has('plugin-tasks:state')).toBe(true)
    expect(kv.has('plugin-tasks:logs')).toBe(true)

    setActivePinia(createPinia())
    const reloaded = useTaskStore()
    await reloaded.load()
    expect(reloaded.logs).toHaveLength(1)
    expect(reloaded.state['demo.tasks'].t1.runs).toBe(1)
  })
})

describe('任务仓库', () => {
  it('清单任务只能启停，不能改结构或删除', async () => {
    const m = manifest({ tasks: [task()] })
    const { tasks } = await setup(m)
    await tasks.update(m, 't1', { enabled: false })
    expect(tasks.find(m, 't1')!.state.enabled).toBe(false)
    await expect(tasks.update(m, 't1', { name: '改名' })).rejects.toThrow('只允许修改 enabled')
    await expect(tasks.update(m, 't1', { enabled: 'yes' })).rejects.toThrow('布尔值')
    await expect(tasks.remove(m, 't1')).rejects.toThrow('不能删除')
    await expect(tasks.update(m, 'nope', { enabled: true })).rejects.toThrow('任务不存在')
  })

  it('自建任务可创建、改名改调度与删除', async () => {
    const m = manifest()
    const { tasks } = await setup(m)
    const def = await tasks.create(m, {
      id: 'c1',
      name: '自建',
      schedule: { everyMs: 60_000 },
      steps: [{ type: 'notify', message: 'hi' }],
    })
    expect(def.id).toBe('c1')
    expect(tasks.tasksOf(m).map((t) => t.source)).toEqual(['custom'])
    expect(tasks.find(m, 'c1')!.state.nextRunAt).toBe(T0.getTime() + 60_000)

    await expect(
      tasks.create(m, { id: 'c1', name: '重复', schedule: { everyMs: 60_000 }, steps: [{ type: 'notify', message: 'x' }] }),
    ).rejects.toThrow('已存在')
    await expect(tasks.create(m, { id: 'c2', name: '非法', schedule: { cron: 'x' }, steps: [] })).rejects.toThrow()

    await tasks.update(m, 'c1', { name: '改名', schedule: { everyMs: 120_000 } })
    expect(tasks.find(m, 'c1')!.def.name).toBe('改名')
    expect(tasks.find(m, 'c1')!.state.nextRunAt).toBe(T0.getTime() + 120_000)

    await tasks.remove(m, 'c1')
    expect(tasks.tasksOf(m)).toHaveLength(0)
    await expect(tasks.remove(m, 'c1')).rejects.toThrow('任务不存在')
  })

  it('自建任务到点执行；插件卸载后运行状态被清理', async () => {
    const m = manifest()
    const { tasks } = await setup(m)
    await tasks.create(m, {
      id: 'c1',
      name: '自建',
      schedule: { everyMs: 60_000 },
      steps: [storageStep('custom', 'yes')],
    })
    await tick()
    expect(stored('custom')).toBeUndefined()

    vi.setSystemTime(at(9, 1, 5))
    await tick()
    expect(stored('custom')).toBe('yes')

    await tasks.reconcile([m])
    expect(tasks.state['demo.tasks'].c1).toBeDefined()
    await tasks.reconcile([])
    expect(tasks.state['demo.tasks']).toBeUndefined()
  })

  it('载入时丢弃损坏的任务、状态与日志', async () => {
    kv.set('plugin-tasks:custom', JSON.stringify({ 'demo.tasks': [{ id: 'ok', name: 'n', schedule: { everyMs: 60_000 }, steps: [{ type: 'notify', message: 'x' }] }, { id: 'bad' }] }))
    kv.set('plugin-tasks:state', JSON.stringify({ 'demo.tasks': { ok: { enabled: false, runs: 3, nextRunAt: 'x' } }, broken: 1 }))
    kv.set('plugin-tasks:logs', JSON.stringify([{ pluginId: 'demo.tasks', taskId: 'ok', startedAt: 1, steps: [] }, { nope: true }]))
    setActivePinia(createPinia())
    const tasks = useTaskStore()
    await tasks.load()
    expect(tasks.custom['demo.tasks'].map((t) => t.id)).toEqual(['ok'])
    expect(tasks.state['demo.tasks'].ok).toEqual({ enabled: false, runs: 3 })
    expect(tasks.logs).toHaveLength(1)
  })
})
