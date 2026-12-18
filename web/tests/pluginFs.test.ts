import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

import {
  getAuthorizedDirs,
  isAbsolutePath,
  isInsideDir,
  normalizePath,
  pluginFsSupported,
  pluginList,
  pluginRead,
  pluginRemove,
  pluginWrite,
  setAuthorizedDirs,
} from '../src/plugins/fs'

const manifest: PluginManifest = {
  id: 'demo.fs',
  name: '文件插件',
  version: '1.0.0',
  description: '用于测试的插件',
  permissions: ['fs:read', 'fs:write'],
  contributes: { composerActions: [{ id: 'a', label: '按钮', action: { type: 'notify', message: 'x' } }] },
}

interface Call {
  pluginId?: string
  op: string
  args: Record<string, unknown>
}

const fsCalls: Call[] = []
const hostCalls: Call[] = []
let fsResult: unknown = { ok: true, data: { path: 'a.txt', content: 'hi' } }
let hostImpl: (op: string, args: Record<string, unknown>) => Promise<HostRunResult> = async () => ({ ok: true, output: '' })

function fakeWindow(platform: string) {
  vi.stubGlobal('window', {
    __tlPlugin: {
      available: true,
      platform,
      fs: async (pluginId: string, op: string, args: Record<string, unknown>) => {
        fsCalls.push({ pluginId, op, args })
        return fsResult
      },
      net: async () => ({ ok: true, data: {} }),
      pickDir: async () => ({ ok: true, path: 'C:\\picked' }),
    },
    __tlHost: {
      available: true,
      platform,
      run: async (op: string, args: Record<string, unknown>) => {
        hostCalls.push({ op, args })
        return hostImpl(op, args)
      },
    },
  })
}

beforeEach(() => {
  kv.clear()
  fsCalls.length = 0
  hostCalls.length = 0
  fsResult = { ok: true, data: { path: 'a.txt', content: 'hi' } }
  hostImpl = async () => ({ ok: true, output: '' })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('路径判断与规范化', () => {
  it('isAbsolutePath 区分 Windows 与 POSIX', () => {
    expect(isAbsolutePath('C:\\a', true)).toBe(true)
    expect(isAbsolutePath('c:/a', true)).toBe(true)
    expect(isAbsolutePath('\\\\server\\share\\a', true)).toBe(true)
    expect(isAbsolutePath('\\a', true)).toBe(true)
    expect(isAbsolutePath('a\\b.txt', true)).toBe(false)
    expect(isAbsolutePath('/a/b', false)).toBe(true)
    expect(isAbsolutePath('a/b', false)).toBe(false)
  })

  it('normalizePath：Windows 解析 . / ..，拒绝设备路径与无盘符根路径', () => {
    expect(normalizePath('C:\\work\\.\\a\\..\\b\\', true)).toBe('C:\\work\\b')
    expect(normalizePath('c:/work//a', true)).toBe('C:\\work\\a')
    expect(normalizePath('\\\\server\\share\\a\\..\\b', true)).toBe('\\\\server\\share\\b')
    expect(normalizePath('a\\..\\..\\b', true)).toBe('..\\b')
    expect(() => normalizePath('C:\\..\\a', true)).toThrow('越界')
    expect(() => normalizePath('\\\\?\\C:\\a', true)).toThrow('设备路径')
    expect(() => normalizePath('\\a', true)).toThrow('不支持的路径格式')
    expect(() => normalizePath('C:a', true)).toThrow('相对驱动器')
    expect(() => normalizePath('a\0b', true)).toThrow('非法字符')
    expect(() => normalizePath('  ', true)).toThrow('不能为空')
  })

  it('normalizePath：POSIX', () => {
    expect(normalizePath('/work/./a/../b/', false)).toBe('/work/b')
    expect(normalizePath('a/../../b', false)).toBe('../b')
    expect(() => normalizePath('/../a', false)).toThrow('越界')
  })

  it('isInsideDir：同级前缀不算包含，Windows 忽略大小写', () => {
    expect(isInsideDir('C:\\work', 'C:\\work\\a\\b.txt', true)).toBe(true)
    expect(isInsideDir('c:\\Work', 'C:\\WORK\\a', true)).toBe(true)
    expect(isInsideDir('C:\\work', 'C:\\work', true)).toBe(true)
    expect(isInsideDir('C:\\work', 'C:\\work2\\a', true)).toBe(false)
    expect(isInsideDir('C:\\work', 'C:\\work\\..\\x', true)).toBe(false)
    expect(isInsideDir('/work', '/work/a', false)).toBe(true)
    expect(isInsideDir('/work', '/workspace/a', false)).toBe(false)
    expect(isInsideDir('work', '/work/a', false)).toBe(false)
  })
})

describe('专属目录（相对路径）', () => {
  beforeEach(() => fakeWindow('win32'))

  it('读写列删都走主进程专属目录，不触发本机能力审批', async () => {
    expect(pluginFsSupported()).toBe(true)
    await pluginRead(manifest, 'a.txt')
    await pluginWrite(manifest, 'dir/b.txt', '内容')
    await pluginList(manifest, '')
    await pluginRemove(manifest, 'a.txt')
    expect(fsCalls).toEqual([
      { pluginId: 'demo.fs', op: 'read', args: { path: 'a.txt' } },
      { pluginId: 'demo.fs', op: 'write', args: { path: 'dir/b.txt', content: '内容' } },
      { pluginId: 'demo.fs', op: 'list', args: { path: '' } },
      { pluginId: 'demo.fs', op: 'remove', args: { path: 'a.txt' } },
    ])
    expect(hostCalls).toHaveLength(0)
  })

  it('主进程报错时抛出中文错误', async () => {
    fsResult = { ok: false, error: '路径越出插件专属目录' }
    await expect(pluginRead(manifest, '../x')).rejects.toThrow('路径越出插件专属目录')
  })

  it('空路径被拒', async () => {
    await expect(pluginRead(manifest, '  ')).rejects.toThrow('path 不能为空')
    expect(fsCalls).toHaveLength(0)
  })

  it('浏览器环境拒绝', async () => {
    vi.stubGlobal('window', {})
    expect(pluginFsSupported()).toBe(false)
    await expect(pluginRead(manifest, 'a.txt')).rejects.toThrow('仅桌面客户端支持')
  })
})

describe('已授权目录（绝对路径）', () => {
  beforeEach(async () => {
    fakeWindow('win32')
    await setAuthorizedDirs('demo.fs', ['C:\\work'])
  })

  it('读取：落在授权目录内才走本机能力', async () => {
    hostImpl = async () => ({ ok: true, output: '文件内容' })
    await expect(pluginRead(manifest, 'C:\\work\\a.txt')).resolves.toEqual({ path: 'C:\\work\\a.txt', content: '文件内容' })
    expect(hostCalls).toEqual([{ op: 'read', args: { path: 'C:\\work\\a.txt' } }])
    expect(fsCalls).toHaveLength(0)
  })

  it('未授权路径直接拒绝，不触发本机能力', async () => {
    await expect(pluginRead(manifest, 'C:\\Windows\\win.ini')).rejects.toThrow('不在插件已授权的目录内')
    await expect(pluginWrite(manifest, 'C:\\work2\\a.txt', 'x')).rejects.toThrow('不在插件已授权的目录内')
    await expect(pluginList(manifest, 'D:\\')).rejects.toThrow('不在插件已授权的目录内')
    expect(hostCalls).toHaveLength(0)
  })

  it('写入：返回主进程写入的字节数', async () => {
    hostImpl = async () => ({ ok: true, output: JSON.stringify({ bytes: 12 }) })
    await expect(pluginWrite(manifest, 'C:\\work\\sub\\a.txt', '内容')).resolves.toEqual({
      path: 'C:\\work\\sub\\a.txt',
      bytes: 12,
    })
    expect(hostCalls[0].args).toMatchObject({ path: 'C:\\work\\sub\\a.txt', content: '内容', createDirs: true })
  })

  it('列目录：把主进程 JSON 输出转成条目', async () => {
    hostImpl = async () => ({
      ok: true,
      output: JSON.stringify([
        { path: 'C:\\work\\a.txt', dir: false, size: 3, updatedAt: 'x' },
        { path: 'C:\\work\\sub', dir: true },
        { bad: 1 },
      ]),
      truncated: true,
    })
    const res = await pluginList(manifest, 'C:\\work')
    expect(res.entries).toEqual([
      { name: 'a.txt', path: 'C:\\work\\a.txt', dir: false, size: 3, updatedAt: 'x' },
      { name: 'sub', path: 'C:\\work\\sub', dir: true },
    ])
    expect(res.truncated).toBe(true)
  })

  it('本机能力报错（如用户拒绝审批）时抛出', async () => {
    hostImpl = async () => ({ ok: false, output: '', error: '用户拒绝了该文件操作' })
    await expect(pluginRead(manifest, 'C:\\work\\a.txt')).rejects.toThrow('用户拒绝了该文件操作')
  })

  it('删除仅限专属目录', async () => {
    await expect(pluginRemove(manifest, 'C:\\work\\a.txt')).rejects.toThrow('仅限插件专属目录')
    expect(hostCalls).toHaveLength(0)
  })

  it('授权目录持久化、去重并忽略空项', async () => {
    await setAuthorizedDirs('demo.fs', ['C:\\work', 'C:\\work', ' ', 'D:\\data'])
    expect(await getAuthorizedDirs('demo.fs')).toEqual(['C:\\work', 'D:\\data'])
    expect(kv.get('plugin:demo.fs:fs:dirs')).toBe(JSON.stringify(['C:\\work', 'D:\\data']))
  })

  it('POSIX：授权目录按大小写敏感比较', async () => {
    fakeWindow('linux')
    await setAuthorizedDirs('demo.fs', ['/work'])
    hostImpl = async () => ({ ok: true, output: 'ok' })
    await expect(pluginRead(manifest, '/work/a.txt')).resolves.toEqual({ path: '/work/a.txt', content: 'ok' })
    await expect(pluginRead(manifest, '/Work/a.txt')).rejects.toThrow('不在插件已授权的目录内')
  })
})
