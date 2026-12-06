/**
 * 内置 Windows 桌面操作 MCP 桥：
 * - 子进程：uia-mcp（stdio JSON-RPC，.NET UI Automation）
 * - 对外：127.0.0.1:17392/mcp（Streamable HTTP 的最小子集，JSON 响应）
 *
 * 本机能力关闭时 tools/list 返回空数组；动作类工具（uia_action）每次都走审批，
 * 只读工具在开启本机能力后直接放行。
 */
const http = require('http')
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const { getMode, requestApproval } = require('./host')

const PORT = Number(process.env.TIANLING_MCP_PORT) || 17392
const REQUEST_TIMEOUT = 120000
const MAX_BODY = 8 * 1024 * 1024
const MAX_LINE = 8 * 1024 * 1024

let server = null
let child = null
let childInitialized = false
let childStarting = null
let stdoutBuffer = ''
let lastError = ''
let nextId = 1
const pending = new Map()
let sessionSeq = 0

function packageDir() {
  const packaged = path.join(process.resourcesPath || '', 'uia-mcp')
  if (process.resourcesPath && fs.existsSync(packaged)) return packaged
  return path.join(__dirname, 'node_modules', 'uia-mcp')
}

function findExecutable(dir) {
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name)
      if (ent.isDirectory()) {
        if (ent.name !== 'node_modules') stack.push(full)
        continue
      }
      if (/\.exe$/i.test(ent.name) && /(mcp|uia)/i.test(ent.name)) return full
    }
  }
  return ''
}

function resolveLaunch() {
  const dir = packageDir()
  if (!fs.existsSync(dir)) return null
  const exe = findExecutable(dir)
  if (exe) return { cmd: exe, args: [], env: process.env }
  const bin = path.join(dir, 'bin', 'uia-mcp.js')
  if (fs.existsSync(bin)) {
    return {
      cmd: process.execPath,
      args: [bin],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }
  }
  return null
}

function failPending(error) {
  for (const [id, item] of pending) {
    clearTimeout(item.timer)
    item.reject(error)
    pending.delete(id)
  }
}

function onStdout(chunk) {
  stdoutBuffer += chunk
  if (stdoutBuffer.length > MAX_LINE) {
    stdoutBuffer = ''
    return
  }
  let index = stdoutBuffer.indexOf('\n')
  while (index >= 0) {
    const line = stdoutBuffer.slice(0, index).trim()
    stdoutBuffer = stdoutBuffer.slice(index + 1)
    index = stdoutBuffer.indexOf('\n')
    if (!line || (line[0] !== '{' && line[0] !== '[')) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    if (msg && msg.id !== undefined) {
      const item = pending.get(msg.id)
      if (!item) continue
      clearTimeout(item.timer)
      pending.delete(msg.id)
      if (msg.error) item.reject(new Error(msg.error.message || 'MCP 子进程返回错误'))
      else item.resolve(msg.result)
    }
  }
}

function killChild() {
  if (child) {
    try {
      child.kill()
    } catch {
      // 忽略
    }
    child = null
  }
  childInitialized = false
  stdoutBuffer = ''
  failPending(new Error('桌面操作 MCP 已停止'))
}

function ensureChild() {
  if (child && !child.killed) return Promise.resolve()
  if (childStarting) return childStarting

  childStarting = new Promise((resolve, reject) => {
    const launch = resolveLaunch()
    if (!launch) {
      lastError = '未找到 uia-mcp 运行时（安装包缺少 resources/uia-mcp）'
      reject(new Error(lastError))
      return
    }
    let proc
    try {
      proc = spawn(launch.cmd, launch.args, {
        cwd: path.dirname(launch.cmd),
        env: launch.env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (e) {
      lastError = e.message
      reject(e)
      return
    }
    child = proc
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', onStdout)
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (d) => {
      const text = String(d || '').trim()
      if (text) lastError = text.slice(-500)
    })
    proc.on('error', (e) => {
      lastError = e.message
      failPending(e)
      child = null
      childInitialized = false
    })
    proc.on('exit', (code) => {
      if (child === proc) child = null
      childInitialized = false
      lastError = `uia-mcp 已退出（code=${code}）${lastError ? `：${lastError}` : ''}`
      failPending(new Error(lastError))
    })
    // stderr 只在需要时读取；MCP 子进程不保证就绪输出，直接 resolve
    resolve()
  }).finally(() => {
    childStarting = null
  })

  return childStarting
}

function send(method, params, isNotification) {
  return ensureChild().then(
    () =>
      new Promise((resolve, reject) => {
        const payload = { jsonrpc: '2.0', method }
        if (params !== undefined) payload.params = params
        const id = isNotification ? undefined : nextId++
        if (id !== undefined) payload.id = id

        const write = () => {
          try {
            child.stdin.write(`${JSON.stringify(payload)}\n`)
          } catch (e) {
            reject(e)
            return
          }
          if (isNotification) {
            resolve(null)
            return
          }
          const timer = setTimeout(() => {
            pending.delete(id)
            reject(new Error('桌面操作 MCP 请求超时'))
          }, REQUEST_TIMEOUT)
          pending.set(id, { resolve, reject, timer })
        }

        if (childInitialized) {
          write()
          return
        }
        // 子进程首次调用前先握手
        const initPayload = {
          jsonrpc: '2.0',
          id: nextId++,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'tianling-desktop', version: '0.1.0' },
          },
        }
        const initId = initPayload.id
        const timer = setTimeout(() => {
          pending.delete(initId)
          reject(new Error('桌面操作 MCP 初始化超时'))
        }, REQUEST_TIMEOUT)
        pending.set(initId, {
          resolve: () => {
            clearTimeout(timer)
            childInitialized = true
            send('notifications/initialized', {}, true).catch(() => {})
            write()
          },
          reject: (e) => {
            clearTimeout(timer)
            reject(e)
          },
          timer,
        })
        try {
          child.stdin.write(`${JSON.stringify(initPayload)}\n`)
        } catch (e) {
          reject(e)
        }
      }),
  )
}

function isActionTool(name) {
  return name === 'uia_action'
}

function approvalDetail(name, args) {
  let body = ''
  try {
    body = JSON.stringify(args ?? {})
  } catch {
    body = String(args ?? '')
  }
  if (body.length > 500) body = `${body.slice(0, 500)}…`
  return `工具：${name}\n参数：${body}`
}

async function handleRpc(msg) {
  const method = msg && msg.method
  const id = msg && Object.prototype.hasOwnProperty.call(msg, 'id') ? msg.id : undefined
  const params = (msg && msg.params) || {}
  const isNotification = id === undefined

  if (method === 'initialize') {
    sessionSeq++
    return {
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'tianling-desktop', version: '0.1.0' },
      },
      headers: { 'Mcp-Session-Id': `tianling-${sessionSeq}` },
    }
  }
  if (isNotification) return { accepted: true }

  if (getMode() === 'off') {
    if (method === 'tools/list') return { result: { tools: [] } }
    return { error: { code: -32000, message: '本机能力已关闭，请在「设置 → 本机能力」中开启' } }
  }

  try {
    if (method === 'tools/list') {
      const result = await send('tools/list', params, false)
      return { result: result || { tools: [] } }
    }
    if (method === 'tools/call') {
      const name = String(params.name || '')
      if (isActionTool(name)) {
        const allowed = await requestApproval(
          'command',
          '执行桌面自动化操作',
          approvalDetail(name, params.arguments),
          'mcp:uia_action',
        )
        if (!allowed) return { error: { code: -32000, message: '用户拒绝了该桌面操作' } }
      }
      const result = await send('tools/call', params, false)
      return { result }
    }
    return { error: { code: -32601, message: `不支持的方法：${String(method)}` } }
  } catch (e) {
    return { error: { code: -32000, message: e instanceof Error ? e.message : String(e) } }
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function createHandler() {
  return async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: 'Not Found' } }))
      return
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: 'Method Not Allowed' } }))
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: 'Method Not Allowed' } }))
      return
    }

    let payload
    try {
      payload = JSON.parse(await readBody(req))
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: String(e.message || e) } }))
      return
    }

    const messages = Array.isArray(payload) ? payload : [payload]
    const replies = []
    let headers = {}
    let onlyNotifications = true
    for (const msg of messages) {
      const out = await handleRpc(msg)
      if (out && out.headers) headers = { ...headers, ...out.headers }
      if (out && out.accepted) continue
      onlyNotifications = false
      const id = msg && Object.prototype.hasOwnProperty.call(msg, 'id') ? msg.id : null
      if (out && out.error) replies.push({ jsonrpc: '2.0', id, error: out.error })
      else replies.push({ jsonrpc: '2.0', id, result: out ? out.result : {} })
    }

    if (onlyNotifications) {
      res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end()
      return
    }
    const body = JSON.stringify(Array.isArray(payload) ? replies : replies[0])
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
    res.end(body)
  }
}

function startMcpBridge() {
  // 桌面操作 MCP 依赖 uia-mcp（Windows UI Automation），其他平台不启动
  if (process.platform !== 'win32') {
    console.log('[tianling-mcp] 当前平台不支持桌面操作 MCP，已跳过')
    return Promise.resolve()
  }
  if (server) return Promise.resolve()
  return new Promise((resolve, reject) => {
    server = http.createServer(createHandler())
    server.once('error', reject)
    server.listen(PORT, '127.0.0.1', () => {
      server.off('error', reject)
      server.on('error', (e) => console.error('[tianling-mcp] 服务错误：', e))
      resolve()
    })
  })
}

function stopMcpBridge() {
  killChild()
  if (server) {
    server.close()
    server = null
  }
}

module.exports = { startMcpBridge, stopMcpBridge }
