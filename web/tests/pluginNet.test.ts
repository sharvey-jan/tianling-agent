import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { PluginManifest } from '../src/plugins/types'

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

import { getApprovedHosts, isHostAllowed, pluginFetch, setApprovedHosts } from '../src/plugins/net'
import { useConfirmStore } from '../src/stores/confirm'

const manifest = (over: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'demo.net',
  name: '网络插件',
  version: '1.0.0',
  description: '用于测试的插件',
  permissions: ['net'],
  contributes: { composerActions: [{ id: 'a', label: '按钮', action: { type: 'notify', message: 'x' } }] },
  ...over,
})

interface NetCall {
  pluginId: string
  args: Record<string, unknown>
}

let netCalls: NetCall[] = []
let netResult: unknown = {
  ok: true,
  data: {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/plain' },
    body: 'hi',
    finalUrl: 'https://api.example.com/a',
  },
}

function fakeWindow() {
  vi.stubGlobal('window', {
    __tlPlugin: {
      available: true,
      platform: 'win32',
      fs: async () => ({ ok: true, data: {} }),
      net: async (pluginId: string, args: Record<string, unknown>) => {
        netCalls.push({ pluginId, args })
        return netResult
      },
      pickDir: async () => ({ ok: false, canceled: true }),
    },
  })
}

/** 让确认框按指定结果自动应答，返回 spy 以便断言弹窗次数。 */
function autoConfirm(yes: boolean) {
  return vi.spyOn(useConfirmStore(), 'ask').mockResolvedValue(yes)
}

beforeEach(() => {
  kv.clear()
  netCalls = []
  setActivePinia(createPinia())
  fakeWindow()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('isHostAllowed', () => {
  it('精确匹配、端口与通配子域', () => {
    expect(isHostAllowed(new URL('https://api.example.com/a'), ['api.example.com'])).toBe(true)
    expect(isHostAllowed(new URL('https://API.example.com/a'), ['api.example.com'])).toBe(true)
    expect(isHostAllowed(new URL('https://other.example.com/a'), ['api.example.com'])).toBe(false)
    expect(isHostAllowed(new URL('http://127.0.0.1:8080/a'), ['127.0.0.1:8080'])).toBe(true)
    expect(isHostAllowed(new URL('http://127.0.0.1:9090/a'), ['127.0.0.1:8080'])).toBe(false)
    expect(isHostAllowed(new URL('https://a.cdn.example.com/x'), ['*.cdn.example.com'])).toBe(true)
    expect(isHostAllowed(new URL('https://cdn.example.com/x'), ['*.cdn.example.com'])).toBe(false)
    expect(isHostAllowed(new URL('https://evil-cdn.example.com/x'), ['*.cdn.example.com'])).toBe(false)
    expect(isHostAllowed(new URL('https://api.example.com/a'), [])).toBe(false)
  })
})

describe('清单白名单', () => {
  it('白名单内域名交给主进程执行并映射结果', async () => {
    const m = manifest({ network: { allowedHosts: ['api.example.com'] } })
    const ask = autoConfirm(true)
    const res = await pluginFetch(m, { url: 'https://api.example.com/a', method: 'get', body: 'ignored' })
    expect(ask).not.toHaveBeenCalled()
    expect(netCalls).toEqual([
      {
        pluginId: 'demo.net',
        args: { url: 'https://api.example.com/a', method: 'GET', headers: {}, body: undefined, allowedHosts: ['api.example.com'] },
      },
    ])
    expect(res).toEqual({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/plain' },
      body: 'hi',
      finalUrl: 'https://api.example.com/a',
    })
  })

  it('白名单外域名直接拒绝，不弹确认也不发请求', async () => {
    const m = manifest({ network: { allowedHosts: ['api.example.com'] } })
    const ask = autoConfirm(true)
    await expect(pluginFetch(m, { url: 'https://evil.example.org/a' })).rejects.toThrow('不在插件声明的白名单内')
    expect(ask).not.toHaveBeenCalled()
    expect(netCalls).toHaveLength(0)
  })

  it('通配子域生效，裸域不生效', async () => {
    const m = manifest({ network: { allowedHosts: ['*.example.com'] } })
    await expect(pluginFetch(m, { url: 'https://a.example.com/x' })).resolves.toMatchObject({ status: 200 })
    await expect(pluginFetch(m, { url: 'https://example.com/x' })).rejects.toThrow('不在插件声明的白名单内')
  })
})

describe('首次授权', () => {
  it('未声明白名单时逐域名弹确认，同意后持久化且不再询问', async () => {
    const ask = autoConfirm(true)
    const m = manifest()
    await pluginFetch(m, { url: 'https://api.example.com/a' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[0][1]).toContain('api.example.com')
    expect(netCalls[0].args.allowedHosts).toEqual(['api.example.com'])
    expect(await getApprovedHosts('demo.net')).toEqual(['api.example.com'])

    await pluginFetch(m, { url: 'https://api.example.com/b' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(netCalls).toHaveLength(2)
  })

  it('用户拒绝时不发请求、不记录授权', async () => {
    autoConfirm(false)
    await expect(pluginFetch(manifest(), { url: 'https://api.example.com/a' })).rejects.toThrow('用户拒绝')
    expect(netCalls).toHaveLength(0)
    expect(await getApprovedHosts('demo.net')).toEqual([])
  })

  it('已授权域名列表过滤非法项并去重', async () => {
    await setApprovedHosts('demo.net', ['API.example.com', 'api.example.com', 'not a host', ''])
    expect(await getApprovedHosts('demo.net')).toEqual(['api.example.com'])
    expect(kv.get('plugin:demo.net:net:hosts')).toBe(JSON.stringify(['api.example.com']))
  })
})

describe('请求参数与错误', () => {
  beforeEach(() => {
    autoConfirm(true)
  })

  it('只允许 http(s) 与受限方法', async () => {
    await expect(pluginFetch(manifest(), { url: 'ftp://api.example.com/a' })).rejects.toThrow('仅支持 http / https')
    await expect(pluginFetch(manifest(), { url: 'not a url' })).rejects.toThrow('不是合法的 URL')
    await expect(pluginFetch(manifest(), { url: 'https://api.example.com/a', method: 'TRACE' })).rejects.toThrow('不支持的请求方法')
    expect(netCalls).toHaveLength(0)
  })

  it('headers 必须是非数组对象且值都是字符串', async () => {
    await expect(pluginFetch(manifest(), { url: 'https://api.example.com/a', headers: [] as never })).rejects.toThrow('headers 必须是对象')
    await expect(
      pluginFetch(manifest(), { url: 'https://api.example.com/a', headers: { 'X-A': 1 } as never }),
    ).rejects.toThrow('必须是字符串')
  })

  it('POST 保留请求体与请求头', async () => {
    await pluginFetch(manifest(), {
      url: 'https://api.example.com/a',
      method: 'post',
      headers: { 'Content-Type': 'application/json' },
      body: '{"a":1}',
    })
    expect(netCalls[0].args).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"a":1}',
    })
  })

  it('主进程报错时抛出错误信息', async () => {
    netResult = { ok: false, error: '重定向目标域名 evil.example 未获授权' }
    await expect(pluginFetch(manifest(), { url: 'https://api.example.com/a' })).rejects.toThrow('重定向目标域名')
  })
})

describe('浏览器回退', () => {
  it('没有桌面桥时用 fetch（受 CORS 限制）', async () => {
    vi.stubGlobal('window', {})
    const fetchMock = vi.fn(async () => new Response('browser', { status: 201, headers: { 'x-a': '1' } }))
    vi.stubGlobal('fetch', fetchMock)
    autoConfirm(true)
    const res = await pluginFetch(manifest(), { url: 'https://api.example.com/a' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.example.com/a')
    expect(res).toMatchObject({ ok: true, status: 201, body: 'browser', headers: { 'x-a': '1' } })
  })
})
