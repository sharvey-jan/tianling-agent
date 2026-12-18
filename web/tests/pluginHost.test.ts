import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

/**
 * 桌面插件专属能力（plugin-host.js）单测：
 * 专属目录的读写列删与越界防护、网络请求的域名白名单 / 重定向 / 体积上限、目录选择框。
 * 与 host.test.ts 相同：用假的 Electron 依赖替换模块加载钩子，通过假 ipcMain 驱动真实处理函数。
 */
const isWin = process.platform === 'win32'
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-plugin-userdata-'))
const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-plugin-outside-'))

type Handler = (...args: any[]) => any
const handlers: Record<string, Handler> = {}
let pickResult: { canceled: boolean; filePaths: string[] } = { canceled: false, filePaths: [outsideDir] }
const fakeElectron = {
  app: { getPath: () => userDataDir, on: () => {} },
  ipcMain: {
    handle: (ch: string, fn: Handler) => {
      handlers[ch] = fn
    },
    on: () => {},
  },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog: async () => pickResult },
}

const requireCjs = createRequire(import.meta.url)
const origLoad = (Module as any)._load
;(Module as any)._load = function (request: string, ...rest: any[]) {
  if (request === 'electron') return fakeElectron
  return origLoad.call(this, request, ...rest)
}
const pluginHost = requireCjs('../../desktop/plugin-host.js')
;(Module as any)._load = origLoad
pluginHost.initPluginHost()

const PID = 'demo.plugin'
type HostResult = { ok: boolean; data?: any; error?: string; canceled?: boolean; path?: string }
const fsOp = (op: string, args: Record<string, unknown> = {}, pluginId = PID) =>
  handlers['plugin:fs'](null, pluginId, op, args) as Promise<HostResult>
const net = (args: Record<string, unknown>, pluginId = PID) =>
  handlers['plugin:net'](null, pluginId, args) as Promise<HostResult>
const root = () => pluginHost.pluginRoot(PID) as string

let server: http.Server
let port = 0
let hits = 0

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits++
    res.on('error', () => {})
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c as Buffer))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      switch (url.pathname) {
        case '/hello':
          res.writeHead(200, { 'content-type': 'text/plain', 'x-demo': '1' })
          res.end('你好')
          break
        case '/echo':
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ method: req.method, body, auth: req.headers['x-token'] ?? null }))
          break
        case '/redirect':
          res.writeHead(302, { location: '/hello' })
          res.end()
          break
        case '/redirect-out':
          res.writeHead(302, { location: `http://localhost:${port}/hello` })
          res.end()
          break
        case '/redirect-loop':
          res.writeHead(302, { location: '/redirect-loop' })
          res.end()
          break
        case '/redirect-chain': {
          const n = Number(url.searchParams.get('n') || '0')
          res.writeHead(302, { location: n >= 8 ? '/hello' : `/redirect-chain?n=${n + 1}` })
          res.end()
          break
        }
        case '/see-other':
          res.writeHead(303, { location: '/echo' })
          res.end()
          break
        case '/big':
          res.writeHead(200)
          res.end(Buffer.alloc(6 * 1024 * 1024, 0x61))
          break
        default:
          res.writeHead(404)
          res.end('nope')
      }
    })
  })
  server.on('error', () => {})
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as { port: number }).port
      resolve()
    })
  })
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(outsideDir, { recursive: true, force: true })
})

beforeEach(() => {
  hits = 0
  fs.mkdirSync(root(), { recursive: true })
})

describe('插件专属目录', () => {
  it('写入、读取、列目录、删除', async () => {
    const w = await fsOp('write', { path: 'notes/a.txt', content: '你好，天灵' })
    expect(w).toEqual({ ok: true, data: { path: 'notes/a.txt', bytes: 15 } })
    const r = await fsOp('read', { path: 'notes/a.txt' })
    expect(r).toEqual({ ok: true, data: { path: 'notes/a.txt', content: '你好，天灵' } })

    const top = await fsOp('list', { path: '' })
    expect(top.ok).toBe(true)
    expect(top.data.entries).toEqual([{ name: 'notes', path: 'notes', dir: true }])
    const inner = await fsOp('list', { path: 'notes' })
    expect(inner.data.entries[0]).toMatchObject({ name: 'a.txt', path: 'notes/a.txt', dir: false, size: 15 })
    expect(inner.data.entries[0].updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    expect(await fsOp('remove', { path: 'notes' })).toEqual({ ok: true, data: { path: 'notes' } })
    expect((await fsOp('read', { path: 'notes/a.txt' })).error).toContain('文件不存在')
  })

  it('拒绝非法插件标识、绝对路径与越界路径', async () => {
    expect((await fsOp('read', { path: 'a.txt' }, 'Bad Id')).error).toContain('插件标识不合法')
    expect((await fsOp('read', { path: '../evil.txt' })).error).toContain('越出插件专属目录')
    expect((await fsOp('write', { path: 'a/../../evil.txt', content: 'x' })).error).toContain('越出插件专属目录')
    expect((await fsOp('read', { path: path.join(outsideDir, 'x.txt') })).error).toContain('只接受相对路径')
    expect((await fsOp('read', { path: 'C:\\Windows\\win.ini' })).error).toContain('只接受相对路径')
    expect((await fsOp('read', { path: '/etc/passwd' })).error).toContain('只接受相对路径')
    expect((await fsOp('read', { path: '\\\\?\\C:\\Windows' })).error).toContain('只接受相对路径')
    expect((await fsOp('read', { path: 'a\0b' })).error).toContain('非法字符')
    expect((await fsOp('read', { path: '' })).error).toContain('路径不能为空')
    expect((await fsOp('write', { path: '.', content: 'x' })).error).toContain('专属目录本身')
    expect((await fsOp('remove', { path: '.' })).error).toContain('专属目录本身')
    expect((await fsOp('exec', { path: 'a.txt' })).error).toContain('不支持的文件操作')
    if (isWin) expect((await fsOp('read', { path: 'con.txt' })).error).toContain('保留设备名')
    expect(fs.existsSync(path.join(userDataDir, 'plugins', 'evil.txt'))).toBe(false)
  })

  it('读取不存在 / 非文件 / 二进制 / 超大文件，写入超限被拒', async () => {
    expect((await fsOp('read', { path: 'missing.txt' })).error).toContain('文件不存在')
    await fsOp('write', { path: 'dir/x.txt', content: 'x' })
    expect((await fsOp('read', { path: 'dir' })).error).toContain('不是文件')
    expect((await fsOp('list', { path: 'dir/x.txt' })).error).toContain('不是目录')
    expect((await fsOp('list', { path: 'nope' })).error).toContain('目录不存在')
    expect((await fsOp('remove', { path: 'nope.txt' })).error).toContain('路径不存在')

    fs.writeFileSync(path.join(root(), 'bin.dat'), Buffer.from([0x41, 0x00, 0x42]))
    expect((await fsOp('read', { path: 'bin.dat' })).error).toContain('二进制')
    fs.writeFileSync(path.join(root(), 'big.txt'), 'a'.repeat(1024 * 1024 + 1))
    expect((await fsOp('read', { path: 'big.txt' })).error).toContain('文件过大')
    expect((await fsOp('write', { path: 'huge.txt', content: 'a'.repeat(5 * 1024 * 1024 + 1) })).error).toContain('内容过大')
  })

  it('插件之间互相隔离', async () => {
    await fsOp('write', { path: 'secret.txt', content: 'A' }, 'demo.alpha')
    await fsOp('write', { path: 'secret.txt', content: 'B' }, 'demo.beta')
    expect((await fsOp('read', { path: 'secret.txt' }, 'demo.alpha')).data.content).toBe('A')
    expect((await fsOp('read', { path: 'secret.txt' }, 'demo.beta')).data.content).toBe('B')
    expect((await fsOp('read', { path: '../demo.alpha/secret.txt' }, 'demo.beta')).error).toContain('越出插件专属目录')
  })

  it('拒绝符号链接 / 目录联接，且列目录时跳过', async () => {
    const link = path.join(root(), 'link')
    fs.symlinkSync(outsideDir, link, isWin ? 'junction' : 'dir')
    expect((await fsOp('list', { path: 'link' })).error).toContain('符号链接')
    expect((await fsOp('write', { path: 'link/evil.txt', content: 'x' })).error).toContain('符号链接')
    expect((await fsOp('read', { path: 'link/x.txt' })).error).toContain('符号链接')
    expect(fs.existsSync(path.join(outsideDir, 'evil.txt'))).toBe(false)
    const top = await fsOp('list', { path: '' })
    expect(top.data.entries.some((e: { name: string }) => e.name === 'link')).toBe(false)
  })
})

describe('插件网络请求', () => {
  it('白名单内域名正常返回状态、响应头与响应体', async () => {
    const r = await net({ url: `http://127.0.0.1:${port}/hello`, allowedHosts: ['127.0.0.1'] })
    expect(r.ok).toBe(true)
    expect(r.data.status).toBe(200)
    expect(r.data.body).toBe('你好')
    expect(r.data.headers['x-demo']).toBe('1')
    expect(r.data.finalUrl).toBe(`http://127.0.0.1:${port}/hello`)
    expect(hits).toBe(1)
  })

  it('未授权域名、空白名单与非法协议一律拒绝且不发请求', async () => {
    expect((await net({ url: `http://127.0.0.1:${port}/hello`, allowedHosts: ['example.com'] })).error).toContain('未获授权')
    expect((await net({ url: `http://127.0.0.1:${port}/hello`, allowedHosts: [] })).error).toContain('未授权任何域名')
    expect((await net({ url: `http://127.0.0.1:${port}/hello` })).error).toContain('未授权任何域名')
    expect((await net({ url: `http://127.0.0.1:${port}/hello`, allowedHosts: ['not a host'] })).error).toContain('未授权任何域名')
    expect((await net({ url: 'file:///etc/passwd', allowedHosts: ['127.0.0.1'] })).error).toContain('仅支持 http / https')
    expect((await net({ url: 'not a url', allowedHosts: ['127.0.0.1'] })).error).toContain('不是合法的 URL')
    expect((await net({ url: `http://127.0.0.1:${port}/hello`, allowedHosts: ['127.0.0.1'] }, 'Bad Id')).error).toContain('插件标识不合法')
    expect(hits).toBe(0)
  })

  it('方法、请求头与请求体', async () => {
    const r = await net({
      url: `http://127.0.0.1:${port}/echo`,
      method: 'post',
      headers: { 'X-Token': 'abc' },
      body: '{"a":1}',
      allowedHosts: ['127.0.0.1'],
    })
    expect(JSON.parse(r.data.body)).toEqual({ method: 'POST', body: '{"a":1}', auth: 'abc' })

    expect((await net({ url: `http://127.0.0.1:${port}/echo`, method: 'TRACE', allowedHosts: ['127.0.0.1'] })).error).toContain('不支持的请求方法')
    expect((await net({ url: `http://127.0.0.1:${port}/echo`, headers: { 'X Token': 'a' }, allowedHosts: ['127.0.0.1'] })).error).toContain('请求头名称不合法')
    expect((await net({ url: `http://127.0.0.1:${port}/echo`, headers: 'x', allowedHosts: ['127.0.0.1'] })).error).toContain('headers 必须是对象')
    expect(
      (await net({ url: `http://127.0.0.1:${port}/echo`, body: 'a'.repeat(5 * 1024 * 1024 + 1), allowedHosts: ['127.0.0.1'] })).error,
    ).toContain('请求体超过')

    const g = await net({ url: `http://127.0.0.1:${port}/echo`, method: 'GET', body: 'dropped', allowedHosts: ['127.0.0.1'] })
    expect(JSON.parse(g.data.body).body).toBe('')
  })

  it('重定向：白名单内跟随，越权目标、循环与过多跳数被拒', async () => {
    const ok = await net({ url: `http://127.0.0.1:${port}/redirect`, allowedHosts: ['127.0.0.1'] })
    expect(ok.ok).toBe(true)
    expect(ok.data.body).toBe('你好')
    expect(ok.data.finalUrl).toContain('/hello')

    const out = await net({ url: `http://127.0.0.1:${port}/redirect-out`, allowedHosts: ['127.0.0.1'] })
    expect(out.error).toContain('重定向目标域名 localhost 未获授权')
    expect((await net({ url: `http://127.0.0.1:${port}/redirect-loop`, allowedHosts: ['127.0.0.1'] })).error).toContain('重定向循环')
    expect((await net({ url: `http://127.0.0.1:${port}/redirect-chain`, allowedHosts: ['127.0.0.1'] })).error).toContain('重定向次数过多')
  })

  it('303 把 POST 转为 GET', async () => {
    const r = await net({ url: `http://127.0.0.1:${port}/see-other`, method: 'POST', body: 'x', allowedHosts: ['127.0.0.1'] })
    expect(JSON.parse(r.data.body)).toEqual({ method: 'GET', body: '', auth: null })
  })

  it('响应体超过 5MB 被拒', async () => {
    const r = await net({ url: `http://127.0.0.1:${port}/big`, allowedHosts: ['127.0.0.1'] })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('响应体超过 5MB')
  })

  it('域名匹配规则：端口与通配子域', () => {
    expect(pluginHost.hostAllowed(new URL('http://127.0.0.1:8080/'), ['127.0.0.1:8080'])).toBe(true)
    expect(pluginHost.hostAllowed(new URL('http://127.0.0.1:9090/'), ['127.0.0.1:8080'])).toBe(false)
    expect(pluginHost.hostAllowed(new URL('https://a.cdn.example.com/'), ['*.cdn.example.com'])).toBe(true)
    expect(pluginHost.hostAllowed(new URL('https://cdn.example.com/'), ['*.cdn.example.com'])).toBe(false)
    expect(pluginHost.normalizeHosts(['A.com', 'a.com', 'bad host', 1])).toEqual(['a.com'])
  })
})

describe('目录选择框', () => {
  it('返回用户选择的目录；取消时标记 canceled', async () => {
    pickResult = { canceled: false, filePaths: [outsideDir] }
    expect(await handlers['plugin:pick-dir']()).toEqual({ ok: true, path: outsideDir })
    pickResult = { canceled: true, filePaths: [] }
    expect(await handlers['plugin:pick-dir']()).toEqual({ ok: false, canceled: true })
  })
})
