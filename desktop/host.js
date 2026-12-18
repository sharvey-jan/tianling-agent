/**
 * 桌面本机能力（仅主进程执行）：
 * - 权限模式 off / ask / full 持久化到 userData/host-settings.json
 * - Windows 命令执行、真实文件系统读写/列目录/搜索
 * - 与渲染进程的审批往返：主进程发起、渲染层展示、主进程最终裁决
 *
 * 安全约定：模式只从磁盘读取；命令固定解释器 + 参数数组，不经过 shell 拼接；
 * 文件路径规范化后拒绝设备/UNC 路径与符号链接；所有输出做大小上限。
 */
const { BrowserWindow, app, dialog, ipcMain } = require('electron')
const fs = require('fs')
const fsp = fs.promises
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const isWin = process.platform === 'win32'

const MODES = new Set(['off', 'ask', 'full'])
const MAX_COMMAND_OUTPUT = 64 * 1024
const MAX_READ_BYTES = 1024 * 1024
const MAX_WRITE_BYTES = 5 * 1024 * 1024
const SEARCH_MAX_FILES = 5000
const SEARCH_MAX_RESULTS = 200
const SEARCH_DEADLINE_MS = 20000

let mode = 'off'
let settingsFile = ''
const sessionGrants = new Set()
const pendingApprovals = new Map()
let approvalSeq = 0

function loadMode() {
  settingsFile = path.join(app.getPath('userData'), 'host-settings.json')
  try {
    const data = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    if (MODES.has(data.mode)) mode = data.mode
  } catch {
    // 首次运行 / 文件损坏：保持默认 off
  }
}

function persistMode(next) {
  try {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true })
    fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, mode: next, updatedAt: new Date().toISOString() }, null, 2))
  } catch (e) {
    console.error('[tianling-host] 保存权限模式失败：', e)
  }
}

function getMode() {
  return mode
}

/** 主进程发起审批；完全控制模式与 grantKey 命中会话授权时直接放行。 */
function requestApproval(kind, title, detail, grantKey) {
  if (mode === 'full') return Promise.resolve(true)
  if (grantKey && sessionGrants.has(grantKey)) return Promise.resolve(true)
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
  if (!win) return Promise.resolve(false)

  const id = `apr-${Date.now()}-${++approvalSeq}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingApprovals.delete(id)
      resolve(false)
    }, 5 * 60 * 1000)
    pendingApprovals.set(id, { resolve, timer, grantKey })
    win.webContents.send('host:approval', { id, kind, title, detail })
  })
}

function resolveApproval(id, choice) {
  const pending = pendingApprovals.get(id)
  if (!pending) return
  clearTimeout(pending.timer)
  pendingApprovals.delete(id)
  const ok = choice === 'once' || choice === 'session'
  if (ok && choice === 'session' && pending.grantKey) sessionGrants.add(pending.grantKey)
  pending.resolve(ok)
}

/** 退出/重载时拒绝所有等待中的审批，避免悬挂。 */
function rejectAllApprovals() {
  for (const [id, pending] of pendingApprovals) {
    clearTimeout(pending.timer)
    pending.resolve(false)
    pendingApprovals.delete(id)
  }
}

function ok(output, extra) {
  return { ok: true, output: String(output ?? ''), ...(extra || {}) }
}

function fail(message) {
  return { ok: false, output: '', error: String(message || '执行失败') }
}

function clip(s, n) {
  const text = String(s ?? '')
  return text.length > n ? `${text.slice(0, n)}…` : text
}

function resolvePath(input) {
  const raw = String(input ?? '').trim()
  if (!raw) throw new Error('路径不能为空')
  if (raw.includes('\0')) throw new Error('路径包含非法字符')
  const p = path.resolve(raw)
  if (isWin) {
    if (/^\\\\[?.]\\/i.test(p) || /globalroot/i.test(p)) throw new Error('不支持设备路径')
    if (/^\\\\/.test(p)) throw new Error('不支持网络共享（UNC）路径')
  }
  return p
}

async function ensureNotSymlink(p) {
  try {
    const st = await fsp.lstat(p)
    if (st.isSymbolicLink()) throw new Error('不支持符号链接')
    return st
  } catch (e) {
    if (e && e.code === 'ENOENT') return null
    throw e
  }
}

async function listDir(args) {
  const root = resolvePath(args.path)
  const depth = Math.min(3, Math.max(1, Number(args.depth) || 1))
  const maxEntries = 300
  const out = []

  async function walk(dir, level) {
    if (out.length >= maxEntries) return
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (e) {
      out.push({ path: dir, error: `无法读取：${e.code || e.message}` })
      return
    }
    for (const ent of entries) {
      if (out.length >= maxEntries) return
      const full = path.join(dir, ent.name)
      if (ent.isSymbolicLink()) continue
      if (ent.isDirectory()) {
        out.push({ path: full, dir: true })
        if (level < depth) await walk(full, level + 1)
      } else {
        let size = 0
        let updatedAt = ''
        try {
          const st = await fsp.stat(full)
          size = st.size
          updatedAt = st.mtime.toISOString()
        } catch {
          // 忽略单个文件的元数据错误
        }
        out.push({ path: full, dir: false, size, updatedAt })
      }
    }
  }

  const st = await ensureNotSymlink(root)
  if (!st) return fail(`路径不存在：${root}`)
  if (!st.isDirectory()) return fail(`不是目录：${root}`)
  await walk(root, 1)
  return ok(JSON.stringify(out, null, 2), { truncated: out.length >= maxEntries })
}

async function readFile(args) {
  const p = resolvePath(args.path)
  const st = await ensureNotSymlink(p)
  if (!st) return fail(`文件不存在：${p}`)
  if (!st.isFile()) return fail(`不是文件：${p}`)
  const limit = Math.min(MAX_READ_BYTES, Math.max(1024, Number(args.maxBytes) || 200 * 1024))
  if (st.size > limit) return fail(`文件过大（${st.size} 字节），上限 ${limit} 字节`)
  const buf = await fsp.readFile(p)
  if (buf.subarray(0, Math.min(8192, buf.length)).includes(0)) {
    return fail('疑似二进制文件，暂不支持读取')
  }
  return ok(buf.toString('utf8'))
}

async function writeFile(args) {
  const p = resolvePath(args.path)
  const content = String(args.content ?? '')
  if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) {
    return fail(`内容过大，上限 ${MAX_WRITE_BYTES} 字节`)
  }
  if (args.createDirs) await fsp.mkdir(path.dirname(p), { recursive: true })
  await fsp.writeFile(p, content, 'utf8')
  return ok(JSON.stringify({ path: p, bytes: Buffer.byteLength(content, 'utf8') }))
}

function globToRegExp(glob) {
  const escaped = String(glob)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

async function searchFiles(args) {
  const root = resolvePath(args.root)
  const query = String(args.query ?? '').trim()
  if (!query) return fail('搜索关键词不能为空')
  const modeName = String(args.mode || 'content').toLowerCase()
  const matcher = args.glob ? globToRegExp(args.glob) : null
  const maxResults = Math.min(SEARCH_MAX_RESULTS, Math.max(1, Number(args.limit) || 50))
  const started = Date.now()
  const results = []
  let visited = 0

  async function walk(dir) {
    if (results.length >= maxResults || visited >= SEARCH_MAX_FILES) return
    if (Date.now() - started > SEARCH_DEADLINE_MS) return
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (results.length >= maxResults || visited >= SEARCH_MAX_FILES) return
      if (ent.isSymbolicLink()) continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        await walk(full)
        continue
      }
      visited++
      if (matcher && !matcher.test(ent.name)) continue

      if (modeName === 'name') {
        if (ent.name.toLowerCase().includes(query.toLowerCase())) {
          results.push({ path: full, name: ent.name })
        }
        continue
      }

      // 内容搜索：跳过明显二进制扩展名与超大文件
      if (/\.(exe|dll|sys|bin|png|jpe?g|gif|webp|ico|zip|7z|rar|gz|mp4|mp3|wav|pdf|docx?|xlsx?|pptx?)$/i.test(ent.name)) {
        continue
      }
      let st
      try {
        st = await fsp.stat(full)
      } catch {
        continue
      }
      if (!st.isFile() || st.size > MAX_READ_BYTES) continue
      let text
      try {
        text = await fsp.readFile(full, 'utf8')
      } catch {
        continue
      }
      if (text.includes('\0')) continue
      const lines = text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(query.toLowerCase())) {
          results.push({ path: full, line: i + 1, text: clip(lines[i].trim(), 200) })
          if (results.length >= maxResults) break
        }
      }
    }
  }

  const st = await ensureNotSymlink(root)
  if (!st) return fail(`路径不存在：${root}`)
  if (!st.isDirectory()) return fail(`不是目录：${root}`)
  await walk(root)
  return ok(JSON.stringify(results, null, 2), {
    truncated: results.length >= maxResults || visited >= SEARCH_MAX_FILES || Date.now() - started > SEARCH_DEADLINE_MS,
  })
}

function runCommand(args) {
  const command = String(args.command ?? '').trim()
  if (!command) return Promise.resolve(fail('命令不能为空'))
  const useCmd = isWin && String(args.shell || 'powershell').toLowerCase() === 'cmd'
  const timeout = Math.min(120000, Math.max(1000, Number(args.timeoutMs) || 30000))
  let cwd
  try {
    cwd = args.cwd ? resolvePath(args.cwd) : os.homedir()
  } catch (e) {
    return Promise.resolve(fail(e.message))
  }

  return new Promise((resolve) => {
    let child
    if (!isWin) {
      child = spawn('/bin/sh', ['-c', command], {
        cwd,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } else if (useCmd) {
      child = spawn('cmd.exe', ['/d', '/s', '/c', command], {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } else {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
        { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
    }

    let stdout = ''
    let stderr = ''
    let truncated = false
    let settled = false
    let timer = null

    const append = (target, chunk) => {
      const text = chunk.toString('utf8')
      if (target === 'out') {
        if (stdout.length + text.length > MAX_COMMAND_OUTPUT) {
          stdout += text.slice(0, Math.max(0, MAX_COMMAND_OUTPUT - stdout.length))
          truncated = true
        } else stdout += text
      } else {
        if (stderr.length + text.length > MAX_COMMAND_OUTPUT) {
          stderr += text.slice(0, Math.max(0, MAX_COMMAND_OUTPUT - stderr.length))
          truncated = true
        } else stderr += text
      }
    }

    const finish = (exitCode, error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (error) {
        resolve(fail(error))
        return
      }
      const body = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n')
      resolve(ok(body || `（命令结束，退出码 ${exitCode}，无输出）`, { exitCode, truncated }))
    }

    child.stdout.on('data', (c) => append('out', c))
    child.stderr.on('data', (c) => append('err', c))
    child.on('error', (e) => finish(-1, `无法启动命令：${e.message}`))
    child.on('close', (code) => finish(code == null ? -1 : code))

    timer = setTimeout(() => {
      if (settled) return
      try {
        if (isWin) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
        else process.kill(-child.pid, 'SIGKILL')
      } catch {
        try {
          child.kill('SIGKILL')
        } catch {
          // 忽略杀进程失败
        }
      }
      finish(-1, `命令超时（${timeout}ms），已终止`)
    }, timeout)
  })
}

function approvalDetail(op, args) {
  if (op === 'command') {
    const shell = isWin
      ? String(args.shell || 'powershell').toLowerCase() === 'cmd'
        ? 'CMD'
        : 'PowerShell'
      : 'Shell'
    return `执行 ${shell} 命令：\n${clip(args.command, 500)}`
  }
  if (op === 'write') {
    return `写入文件：${args.path}\n内容长度：${Buffer.byteLength(String(args.content ?? ''), 'utf8')} 字节`
  }
  if (op === 'search') {
    return `搜索：${args.query}\n范围：${args.root}\n方式：${args.mode === 'name' ? '文件名' : '内容'}`
  }
  return `读取：${args.path}`
}

async function runOp(op, args) {
  if (mode === 'off') return fail('本机能力已关闭，请在「设置 → 本机能力」中开启')
  const a = args && typeof args === 'object' ? args : {}
  try {
    if (op === 'command') {
      const allowed = await requestApproval('command', '执行 Windows 命令', approvalDetail(op, a), 'cmd')
      if (!allowed) return fail('用户拒绝了该命令')
      return await runCommand(a)
    }
    if (op === 'list' || op === 'read' || op === 'search' || op === 'write') {
      const grantKey = op === 'write' ? 'file:write' : op === 'search' ? 'file:search' : 'file:read'
      if (mode === 'ask') {
        const allowed = await requestApproval('file', op === 'write' ? '写入本机文件' : '访问本机文件', approvalDetail(op, a), grantKey)
        if (!allowed) return fail('用户拒绝了该文件操作')
      }
      if (op === 'list') return await listDir(a)
      if (op === 'read') return await readFile(a)
      if (op === 'write') return await writeFile(a)
      return await searchFiles(a)
    }
    return fail(`不支持的操作：${op}`)
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}

/** 弹出原生目录选择框，供对话页指定当前会话的项目目录。 */
async function pickDir() {
  try {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
    const options = { title: '选择项目目录', properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true }
    return { ok: true, path: res.filePaths[0] }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}

function setMode(next) {
  if (!MODES.has(next)) return Promise.reject(new Error('无效的权限模式'))
  if (next === 'full' && mode !== 'full') {
    return requestApproval(
      'mode',
      '启用完全控制',
      '完全控制模式下，智能体可读写、查找本机任意磁盘文件，并直接执行本机命令与桌面 / 模拟器自动化操作（不再逐次确认）。确定启用？',
      null,
    ).then((ok) => {
      if (!ok) return mode
      mode = next
      persistMode(mode)
      return mode
    })
  }
  mode = next
  persistMode(mode)
  return Promise.resolve(mode)
}

function initHost() {
  loadMode()
  ipcMain.handle('host:mode:get', () => mode)
  ipcMain.handle('host:mode:set', (_e, next) => setMode(next))
  ipcMain.handle('host:run', (_e, op, args) => runOp(op, args))
  ipcMain.handle('host:pick-dir', () => pickDir())
  ipcMain.handle('host:reset-session', () => {
    sessionGrants.clear()
    return true
  })
  ipcMain.on('host:approval:reply', (_e, id, choice) => resolveApproval(id, choice))
  app.on('before-quit', rejectAllApprovals)
}

module.exports = {
  initHost,
  getMode,
  setMode,
  runOp,
  pickDir,
  requestApproval,
  resolveApproval,
  rejectAllApprovals,
  resolvePath,
}
