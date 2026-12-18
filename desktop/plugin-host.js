/**
 * 插件专属能力（仅主进程执行，渲染层只能通过受限 IPC 调用）：
 * - fs：每个插件一个专属目录 userData/plugins/<pluginId>/，只接受相对路径，
 *       拒绝越界 / 设备名 / 符号链接，读写与列目录都有体积上限
 * - net：用 Node fetch 发起 http(s) 请求（避开浏览器 CORS），逐跳校验域名白名单，
 *        限制超时、重定向次数与响应体积
 * - pickDir：原生目录选择框，供用户在插件管理页授权本机目录
 *
 * 安全约定：不信任渲染层入参，插件标识、路径、域名、请求方法与请求头逐项校验；
 * allowedHosts 为空一律拒绝，避免变成开放代理。
 */
const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const fs = require('fs')
const fsp = fs.promises
const path = require('path')

const isWin = process.platform === 'win32'

const PLUGIN_ID_RE = /^[a-z][a-z0-9._-]{2,48}$/
const MAX_READ_BYTES = 1024 * 1024
const MAX_WRITE_BYTES = 5 * 1024 * 1024
const MAX_LIST_ENTRIES = 300
const MAX_NET_BODY = 5 * 1024 * 1024
const NET_TIMEOUT_MS = 30000
const MAX_REDIRECTS = 5
const MAX_HEADERS = 30
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308])
const HOST_RE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/i
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

function ok(data) {
  return { ok: true, data }
}

function fail(message) {
  return { ok: false, error: String(message || '执行失败') }
}

/** 插件专属目录（不存在时由首次写入 / 列目录按需创建）。 */
function pluginRoot(pluginId) {
  if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId)) throw new Error('插件标识不合法')
  return path.join(app.getPath('userData'), 'plugins', pluginId)
}

/**
 * 把相对路径解析到插件专属目录内。allowRoot 为 true 时允许空路径（表示目录本身）。
 * 返回的 rel 是以 / 分隔的相对路径，供渲染层展示。
 */
function resolveInRoot(pluginId, input, allowRoot = false) {
  const root = pluginRoot(pluginId)
  const raw = String(input ?? '').trim()
  if (!allowRoot && !raw) throw new Error('路径不能为空')
  if (raw.includes('\0')) throw new Error('路径包含非法字符')
  if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || /^[\\/]/.test(raw)) {
    throw new Error('插件专属目录只接受相对路径')
  }
  for (const seg of raw.split(/[\\/]+/)) {
    if (isWin && RESERVED_RE.test(seg)) throw new Error(`不支持保留设备名：${seg}`)
  }
  const full = path.resolve(root, raw || '.')
  const rel = path.relative(root, full)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('路径越出插件专属目录')
  if (!rel && !allowRoot) throw new Error('路径不能是专属目录本身')
  return { root, full, rel: rel.split(path.sep).join('/') }
}

/** 专属目录本身及目标路径上任何一级都不能是符号链接（不存在的中段直接放行）。 */
async function assertNoSymlink(root, rel) {
  let cur = root
  for (const seg of ['', ...rel.split('/').filter(Boolean)]) {
    cur = seg ? path.join(cur, seg) : cur
    let st
    try {
      st = await fsp.lstat(cur)
    } catch (e) {
      if (e && e.code === 'ENOENT') return
      throw e
    }
    if (st.isSymbolicLink()) throw new Error('不支持符号链接')
  }
}

async function fsRead(pluginId, args) {
  const { root, full, rel } = resolveInRoot(pluginId, args.path)
  await assertNoSymlink(root, rel)
  const st = await fsp.stat(full).catch(() => null)
  if (!st) throw new Error(`文件不存在：${rel}`)
  if (!st.isFile()) throw new Error(`不是文件：${rel}`)
  if (st.size > MAX_READ_BYTES) throw new Error(`文件过大（${st.size} 字节），上限 ${MAX_READ_BYTES} 字节`)
  const buf = await fsp.readFile(full)
  if (buf.subarray(0, Math.min(8192, buf.length)).includes(0)) throw new Error('疑似二进制文件，暂不支持读取')
  return { path: rel, content: buf.toString('utf8') }
}

async function fsWrite(pluginId, args) {
  const { root, full, rel } = resolveInRoot(pluginId, args.path)
  const content = String(args.content ?? '')
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_WRITE_BYTES) throw new Error(`内容过大，上限 ${MAX_WRITE_BYTES} 字节`)
  await assertNoSymlink(root, rel)
  await fsp.mkdir(path.dirname(full), { recursive: true })
  await fsp.writeFile(full, content, 'utf8')
  return { path: rel, bytes }
}

async function fsList(pluginId, args) {
  const { root, full, rel } = resolveInRoot(pluginId, args.path, true)
  await assertNoSymlink(root, rel)
  const st = await fsp.stat(full).catch(() => null)
  if (!st) throw new Error(`目录不存在：${rel || '.'}`)
  if (!st.isDirectory()) throw new Error(`不是目录：${rel || '.'}`)
  const entries = await fsp.readdir(full, { withFileTypes: true })
  const out = []
  for (const ent of entries) {
    if (out.length >= MAX_LIST_ENTRIES) break
    if (ent.isSymbolicLink()) continue
    const item = { name: ent.name, path: rel ? `${rel}/${ent.name}` : ent.name, dir: ent.isDirectory() }
    if (!item.dir) {
      try {
        const s = await fsp.stat(path.join(full, ent.name))
        item.size = s.size
        item.updatedAt = s.mtime.toISOString()
      } catch {
        // 忽略单个文件的元数据错误
      }
    }
    out.push(item)
  }
  return { path: rel, entries: out, truncated: entries.length > out.length }
}

async function fsRemove(pluginId, args) {
  const { root, full, rel } = resolveInRoot(pluginId, args.path)
  await assertNoSymlink(root, rel)
  const st = await fsp.lstat(full).catch(() => null)
  if (!st) throw new Error(`路径不存在：${rel}`)
  await fsp.rm(full, { recursive: true, force: false })
  return { path: rel }
}

async function runFs(pluginId, op, args) {
  try {
    const a = args && typeof args === 'object' ? args : {}
    if (op === 'read') return ok(await fsRead(pluginId, a))
    if (op === 'write') return ok(await fsWrite(pluginId, a))
    if (op === 'list') return ok(await fsList(pluginId, a))
    if (op === 'remove') return ok(await fsRemove(pluginId, a))
    return fail(`不支持的文件操作：${op}`)
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}

function parseHttpUrl(input) {
  const raw = String(input ?? '').trim()
  if (!raw) throw new Error('请求地址不能为空')
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error('请求地址不是合法的 URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('仅支持 http / https 请求')
  return url
}

/** 归一化白名单：丢弃非法项并去重；结果为空表示没有任何域名被授权。 */
function normalizeHosts(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const host = item.trim().toLowerCase()
    if (HOST_RE.test(host) && !out.includes(host)) out.push(host)
  }
  return out
}

/** 域名是否在白名单内：精确匹配（条目带端口时端口也要一致），或 *.example.com 匹配任意子域。 */
function hostAllowed(url, allowed) {
  const host = String(url.hostname || '').toLowerCase()
  return allowed.some((entry) => {
    const idx = entry.lastIndexOf(':')
    const name = idx > 0 ? entry.slice(0, idx) : entry
    const port = idx > 0 ? entry.slice(idx + 1) : ''
    if (port && port !== String(url.port || '')) return false
    if (name.startsWith('*.')) {
      const suffix = name.slice(1)
      return host.endsWith(suffix) && host.length > suffix.length
    }
    return host === name
  })
}

function sanitizeHeaders(raw) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('headers 必须是对象')
  const entries = Object.entries(raw)
  if (entries.length > MAX_HEADERS) throw new Error(`headers 不能超过 ${MAX_HEADERS} 项`)
  const out = {}
  for (const [k, v] of entries) {
    if (typeof v !== 'string') throw new Error(`headers.${k} 必须是字符串`)
    if (!/^[\w-]+$/.test(k)) throw new Error(`请求头名称不合法：${k}`)
    out[k] = v
  }
  return out
}

async function cancelBody(res) {
  try {
    await res.body?.cancel()
  } catch {
    // 忽略取消失败
  }
}

async function readBody(res) {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_NET_BODY) {
      await cancelBody(res)
      throw new Error('响应体超过 5MB 上限')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function runNet(pluginId, args) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), NET_TIMEOUT_MS)
  try {
    if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId)) return fail('插件标识不合法')
    const a = args && typeof args === 'object' ? args : {}
    const allowed = normalizeHosts(a.allowedHosts)
    if (!allowed.length) return fail('未授权任何域名')
    let current = parseHttpUrl(a.url)
    if (!hostAllowed(current, allowed)) return fail(`域名 ${current.hostname} 未获授权`)
    const method = String(a.method || 'GET').toUpperCase()
    if (!METHODS.has(method)) return fail(`不支持的请求方法：${method}`)
    const headers = sanitizeHeaders(a.headers)
    let body = a.body === undefined || a.body === null ? undefined : String(a.body)
    if (body !== undefined) {
      if (Buffer.byteLength(body, 'utf8') > MAX_NET_BODY) return fail('请求体超过 5MB 上限')
      if (method === 'GET' || method === 'HEAD') body = undefined
    }

    let curMethod = method
    for (let hop = 0; ; hop++) {
      const res = await fetch(current.toString(), {
        method: curMethod,
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal,
      })
      const location = res.headers.get('location')
      if (REDIRECT_STATUS.has(res.status) && location) {
        await cancelBody(res)
        if (hop >= MAX_REDIRECTS) return fail('重定向次数过多')
        let next
        try {
          next = new URL(location, current)
        } catch {
          return fail('重定向地址不合法')
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') return fail('重定向到不支持的协议')
        if (!hostAllowed(next, allowed)) return fail(`重定向目标域名 ${next.hostname} 未获授权`)
        if (next.toString() === current.toString()) return fail('重定向循环')
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && curMethod === 'POST')) {
          curMethod = 'GET'
          body = undefined
        }
        current = next
        continue
      }
      const text = await readBody(res)
      const outHeaders = {}
      res.headers.forEach((v, k) => {
        outHeaders[k] = v
      })
      return ok({
        status: res.status,
        statusText: res.statusText,
        headers: outHeaders,
        body: text,
        finalUrl: current.toString(),
      })
    }
  } catch (e) {
    if (controller.signal.aborted) return fail(`请求超时（${NET_TIMEOUT_MS / 1000} 秒）`)
    return fail(e instanceof Error ? e.message : String(e))
  } finally {
    clearTimeout(timer)
  }
}

async function pickDir() {
  try {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
    const options = { title: '选择插件可访问的目录', properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true }
    return { ok: true, path: res.filePaths[0] }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}

function initPluginHost() {
  ipcMain.handle('plugin:fs', (_e, pluginId, op, args) => runFs(pluginId, op, args))
  ipcMain.handle('plugin:net', (_e, pluginId, args) => runNet(pluginId, args))
  ipcMain.handle('plugin:pick-dir', () => pickDir())
}

module.exports = {
  initPluginHost,
  pluginRoot,
  resolveInRoot,
  hostAllowed,
  normalizeHosts,
  runFs,
  runNet,
}
