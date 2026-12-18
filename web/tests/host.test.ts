import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

/**
 * 桌面本机能力（host.js）的安全路径单测：
 * 权限模式门禁、审批往返与会话授权、路径与体积限制、命令执行（退出码 / 超时 / 输出截断）。
 * host.js 加载时会 require('electron')，这里用假的 Electron 依赖替换模块加载钩子，
 * 并通过假的 ipcMain 拿到真实的 IPC 处理函数来驱动。
 */
const isWin = process.platform === 'win32'
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-host-userdata-'))
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-host-work-'))
// Windows 下审批用例走 CMD（启动快），默认 PowerShell 解释器由命令用例覆盖
const echoCmd = isWin ? { command: 'echo hello', shell: 'cmd' } : { command: 'echo hello' }

type Approval = { id: string; kind: string; title: string; detail: string }
const approvals: Approval[] = []
const handlers: Record<string, (...args: any[]) => any> = {}
const appEvents: Record<string, () => void> = {}
let reply: 'once' | 'session' | 'deny' | null = 'once'
let windows: any[] = []
/** 目录选择框的预设结果（默认用户取消） */
let pickResult: { canceled: boolean; filePaths: string[] } = { canceled: true, filePaths: [] }

const fakeWin = {
  isDestroyed: () => false,
  webContents: {
    send: (channel: string, payload: Approval) => {
      if (channel !== 'host:approval') return
      approvals.push(payload)
      const choice = reply
      if (choice) setImmediate(() => host.resolveApproval(payload.id, choice))
    },
  },
}
const fakeElectron = {
  app: {
    getPath: () => userDataDir,
    on: (ev: string, fn: () => void) => {
      appEvents[ev] = fn
    },
  },
  ipcMain: {
    handle: (ch: string, fn: (...args: any[]) => any) => {
      handlers[ch] = fn
    },
    on: () => {},
  },
  BrowserWindow: { getAllWindows: () => windows },
  dialog: {
    showOpenDialog: async () => pickResult,
  },
}

const requireCjs = createRequire(import.meta.url)
const origLoad = (Module as any)._load
;(Module as any)._load = function (request: string, ...rest: any[]) {
  if (request === 'electron') return fakeElectron
  return origLoad.call(this, request, ...rest)
}
const host = requireCjs('../../desktop/host.js')
;(Module as any)._load = origLoad
host.initHost()

type HostResult = { ok: boolean; output: string; error?: string; exitCode?: number; truncated?: boolean }
const run = (op: string, args: Record<string, unknown> = {}) => handlers['host:run'](null, op, args) as Promise<HostResult>
const setMode = (m: string) => handlers['host:mode:set'](null, m) as Promise<string>
const getMode = () => handlers['host:mode:get']() as string

beforeEach(async () => {
  approvals.length = 0
  reply = 'once'
  windows = [fakeWin]
  handlers['host:reset-session']()
  await setMode('ask')
  approvals.length = 0
})

afterAll(() => {
  host.rejectAllApprovals()
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(workDir, { recursive: true, force: true })
})

describe('本机能力：权限模式与审批', () => {
  it('默认关闭：所有操作被拒且不发审批', async () => {
    await setMode('off')
    const r = await run('command', echoCmd)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('本机能力已关闭')
    const f = await run('read', { path: path.join(workDir, 'a.txt') })
    expect(f.ok).toBe(false)
    expect(approvals).toHaveLength(0)
  })

  it('需审批：命令先弹审批，同意后才执行', async () => {
    const r = await run('command', echoCmd)
    expect(approvals).toHaveLength(1)
    expect(approvals[0].kind).toBe('command')
    expect(approvals[0].detail).toContain(echoCmd.command)
    expect(r.ok).toBe(true)
    expect(r.output).toContain('hello')
  }, 30000)

  it('需审批：拒绝后不执行', async () => {
    reply = 'deny'
    const r = await run('command', echoCmd)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('拒绝')
  })

  it('会话授权：同一授权键后续不再弹审批', async () => {
    reply = 'session'
    expect((await run('command', echoCmd)).ok).toBe(true)
    expect((await run('command', echoCmd)).ok).toBe(true)
    expect(approvals).toHaveLength(1)
  }, 30000)

  it('文件授权键按读写区分：写入授权不覆盖读取', async () => {
    reply = 'session'
    const file = path.join(workDir, 'grant.txt')
    expect((await run('write', { path: file, content: 'x' })).ok).toBe(true)
    expect(approvals[0].title).toContain('写入本机文件')
    expect((await run('read', { path: file })).ok).toBe(true)
    expect(approvals).toHaveLength(2)
    expect(approvals[1].title).toContain('访问本机文件')
  })

  it('完全控制：切换本身要确认，之后不再弹审批', async () => {
    await setMode('full')
    expect(approvals.some((a) => a.kind === 'mode')).toBe(true)
    const before = approvals.length
    const r = await run('command', echoCmd)
    expect(r.ok).toBe(true)
    expect(approvals).toHaveLength(before)
  })

  it('启用完全控制被拒时保持原模式', async () => {
    reply = 'deny'
    expect(await setMode('full')).toBe('ask')
    expect(getMode()).toBe('ask')
  })

  it('无效模式被拒', async () => {
    await expect(setMode('bogus')).rejects.toThrow('无效的权限模式')
  })

  it('没有可用窗口时按拒绝处理', async () => {
    windows = []
    const r = await run('command', echoCmd)
    expect(r.ok).toBe(false)
    expect(approvals).toHaveLength(0)
  })

  it('退出前拒绝所有挂起的审批', async () => {
    reply = null
    const pending = run('command', echoCmd)
    await new Promise((r) => setImmediate(r))
    expect(approvals).toHaveLength(1)
    appEvents['before-quit']()
    const r = await pending
    expect(r.ok).toBe(false)
  })
})

describe('本机能力：路径与文件', () => {
  beforeEach(async () => {
    await setMode('full')
    approvals.length = 0
  })

  it('拒绝空路径、NUL 与（Windows）设备 / UNC 路径', () => {
    expect(() => host.resolvePath('')).toThrow('路径不能为空')
    expect(() => host.resolvePath('a\0b')).toThrow('非法字符')
    if (isWin) {
      expect(() => host.resolvePath('\\\\?\\C:\\Windows')).toThrow('设备路径')
      expect(() => host.resolvePath('\\\\.\\PhysicalDrive0')).toThrow('设备路径')
      expect(() => host.resolvePath('\\\\server\\share\\a.txt')).toThrow('UNC')
    }
  })

  it('写入、读取、列目录', async () => {
    const file = path.join(workDir, 'sub', 'note.txt')
    const w = await run('write', { path: file, content: '你好，天灵', createDirs: true })
    expect(w.ok).toBe(true)
    const r = await run('read', { path: file })
    expect(r.ok).toBe(true)
    expect(r.output).toBe('你好，天灵')
    const l = await run('list', { path: workDir, depth: 2 })
    expect(l.ok).toBe(true)
    expect(l.output).toContain('note.txt')
    expect(l.output).toContain('"dir": true')
  })

  it('读取不存在 / 非文件 / 二进制 / 超大文件', async () => {
    expect((await run('read', { path: path.join(workDir, 'missing.txt') })).error).toContain('文件不存在')
    expect((await run('read', { path: workDir })).error).toContain('不是文件')
    const bin = path.join(workDir, 'bin.dat')
    fs.writeFileSync(bin, Buffer.from([0x41, 0x00, 0x42]))
    expect((await run('read', { path: bin })).error).toContain('二进制')
    const big = path.join(workDir, 'big.txt')
    fs.writeFileSync(big, 'a'.repeat(4096))
    expect((await run('read', { path: big, maxBytes: 1024 })).error).toContain('文件过大')
  })

  it('写入超过上限被拒', async () => {
    const r = await run('write', { path: path.join(workDir, 'huge.txt'), content: 'a'.repeat(5 * 1024 * 1024 + 1) })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('内容过大')
  })

  it('搜索：文件名与内容、glob 过滤、跳过二进制扩展名', async () => {
    const dir = path.join(workDir, 'search')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'report-2026.txt'), '第一行\n关键结论：预算充足\n')
    fs.writeFileSync(path.join(dir, 'notes.md'), '关键结论：排期紧张\n')
    fs.writeFileSync(path.join(dir, 'data.png'), '关键结论')

    const byName = await run('search', { root: dir, query: 'report', mode: 'name' })
    expect(byName.ok).toBe(true)
    expect(byName.output).toContain('report-2026.txt')

    const byContent = await run('search', { root: dir, query: '关键结论' })
    const hits = JSON.parse(byContent.output)
    expect(hits.map((h: any) => path.basename(h.path)).sort()).toEqual(['notes.md', 'report-2026.txt'])
    expect(hits.find((h: any) => h.path.endsWith('report-2026.txt')).line).toBe(2)

    const globbed = await run('search', { root: dir, query: '关键结论', glob: '*.md' })
    expect(JSON.parse(globbed.output)).toHaveLength(1)
    expect((await run('search', { root: dir, query: '  ' })).error).toContain('关键词不能为空')
  })

  it('命令：空命令、非法工作目录、退出码、超时与输出截断', async () => {
    expect((await run('command', { command: '   ' })).error).toContain('命令不能为空')
    if (isWin) {
      const badCwd = await run('command', { command: echoCmd.command, cwd: '\\\\?\\C:\\Windows' })
      expect(badCwd.ok).toBe(false)
      expect(badCwd.error).toContain('设备路径')
    }
    const code = await run('command', { command: 'exit 3' })
    expect(code.ok).toBe(true)
    expect(code.exitCode).toBe(3)

    const slow = await run('command', { command: isWin ? 'Start-Sleep -Seconds 5' : 'sleep 5', timeoutMs: 1000 })
    expect(slow.ok).toBe(false)
    expect(slow.error).toContain('命令超时')

    const big = await run('command', {
      command: isWin ? "'a' * 70000" : 'yes a | head -c 70000',
      timeoutMs: 20000,
    })
    expect(big.ok).toBe(true)
    expect(big.truncated).toBe(true)
    expect(big.output.length).toBeLessThanOrEqual(64 * 1024)
  }, 30000)
})

describe('会话项目目录：原生目录选择框', () => {
  it('选定目录返回路径，用户取消返回 canceled', async () => {
    pickResult = { canceled: false, filePaths: ['F:\\proj'] }
    expect(await handlers['host:pick-dir']()).toEqual({ ok: true, path: 'F:\\proj' })

    pickResult = { canceled: true, filePaths: [] }
    expect(await handlers['host:pick-dir']()).toEqual({ ok: false, canceled: true })

    // 选择框异常时按失败返回，不抛出
    pickResult = { canceled: false, filePaths: [] }
    expect(await handlers['host:pick-dir']()).toEqual({ ok: false, canceled: true })
  })
})
