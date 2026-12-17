/**
 * 桌面客户端本地服务：静态资源 + /api 同源代理。
 *
 * 代理规则与 web/vite.config.ts 保持一致（路径前缀 → 上游、路径重写），
 * 这样渲染层无需区分浏览器 / 桌面环境，API 地址仍用 /api/xxx 相对路径。
 * 只监听 127.0.0.1，不对外网开放。
 */
const http = require('http')
const fs = require('fs')
const path = require('path')
const httpProxy = require('http-proxy')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
}

/** 与 vite.config.ts 的 proxy 一一对应；rewrite 作用于含查询串的完整路径。 */
const PROXY_RULES = [
  {
    prefix: '/api/ollama',
    target: 'http://127.0.0.1:11434',
    rewrite: (p) => p.replace(/^\/api\/ollama/, ''),
  },
  { prefix: '/api/deepseek', target: 'https://api.deepseek.com', rewrite: (p) => p.replace(/^\/api\/deepseek/, '') },
  { prefix: '/api/search', target: 'https://cn.bing.com', rewrite: (p) => p.replace(/^\/api\/search/, '') },
  { prefix: '/api/openai', target: 'https://api.openai.com', rewrite: (p) => p.replace(/^\/api\/openai/, '') },
  { prefix: '/api/claude', target: 'https://api.anthropic.com', rewrite: (p) => p.replace(/^\/api\/claude/, '') },
  {
    prefix: '/api/qwen',
    target: 'https://dashscope.aliyuncs.com/compatible-mode',
    rewrite: (p) => p.replace(/^\/api\/qwen/, ''),
  },
  {
    prefix: '/api/glm',
    target: 'https://open.bigmodel.cn/api/paas/v4',
    rewrite: (p) => p.replace(/^\/api\/glm\/v1/, ''),
  },
  { prefix: '/api/moonshot', target: 'https://api.moonshot.cn', rewrite: (p) => p.replace(/^\/api\/moonshot/, '') },
  {
    prefix: '/api/minimax',
    target: 'https://api.minimax.chat',
    rewrite: (p) =>
      p.replace(/^\/api\/minimax/, '').replace('/v1/chat/completions', '/v1/text/chatcompletion_v2'),
  },
  { prefix: '/api/mimo', target: 'https://api.xiaomimimo.com', rewrite: (p) => p.replace(/^\/api\/mimo/, '') },
  // 内置桌面操作 MCP（Electron 主进程 stdio→HTTP 桥）
  { prefix: '/api/host-mcp', target: 'http://127.0.0.1:17392', rewrite: (p) => p.replace(/^\/api\/host-mcp/, '/mcp') },
  // 内置 Android 模拟器 ADB MCP（Electron 主进程 adb 桥）
  { prefix: '/api/adb-mcp', target: 'http://127.0.0.1:17393', rewrite: (p) => p.replace(/^\/api\/adb-mcp/, '/mcp') },
]

const proxy = httpProxy.createProxyServer({ changeOrigin: true, secure: true, xfwd: false })

proxy.on('error', (err, _req, res) => {
  if (!res || typeof res.writeHead !== 'function') return
  if (res.headersSent) {
    res.end()
    return
  }
  const message = err && err.code === 'ECONNREFUSED' ? '上游服务未启动或不可达' : String((err && err.message) || err)
  res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ error: { message } }))
})

/**
 * 动态 WebDAV 代理：目标地址由渲染层通过 X-WebDAV-Target 头传入。
 * 浏览器直连 WebDAV 常被 CORS 拦截，桌面端统一经本地服务转发。
 */
function handleWebdavProxy(req, res) {
  const raw = req.headers['x-webdav-target']
  let target
  try {
    target = new URL(String(raw || ''))
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: { message: '缺少有效的 WebDAV 目标地址' } }))
    return
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: { message: 'WebDAV 目标只支持 http/https' } }))
    return
  }
  delete req.headers['x-webdav-target']
  delete req.headers.host
  req.url = target.pathname + target.search
  proxy.web(req, res, { target: `${target.protocol}//${target.host}` })
}

function matchRule(rawUrl) {
  const pathname = rawUrl.split('?')[0]
  for (const rule of PROXY_RULES) {
    if (pathname === rule.prefix || pathname.startsWith(`${rule.prefix}/`)) return rule
  }
  return null
}

function proxyRequest(req, res, rule) {
  // rewrite 接收含查询串的完整路径，与 vite.config.ts 的行为一致
  const rewritten = rule.rewrite(req.url || '/')
  req.url = rewritten.startsWith('/') ? rewritten : `/${rewritten}`
  proxy.web(req, res, { target: rule.target })
}

function sendIndex(res, webRoot) {
  let html = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8')
  // 桌面端关闭 PWA Service Worker，避免升级后命中旧缓存
  if (!html.includes('__TIANLING_DESKTOP__')) {
    const tag = '<script>window.__TIANLING_DESKTOP__=true</script>'
    html = /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${tag}`) : `${tag}\n${html}`
  }
  res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' })
  res.end(html)
}

function sendFile(req, res, filePath, ext) {
  const stat = fs.statSync(filePath)
  const immutable = filePath.split(path.sep).includes('assets')
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  fs.createReadStream(filePath).pipe(res)
}

function handleStatic(req, res, webRoot) {
  let pathname
  try {
    pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname)
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Bad Request')
    return
  }
  if (pathname === '/' || pathname === '') pathname = '/index.html'

  // 未匹配到代理规则的 /api/* 一律 404，避免被 SPA 回退成 index.html
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: { message: '未知的 API 路径' } }))
    return
  }

  const filePath = path.normalize(path.join(webRoot, pathname))
  const rootWithSep = webRoot.endsWith(path.sep) ? webRoot : webRoot + path.sep
  if (!filePath.startsWith(rootWithSep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Forbidden')
    return
  }

  const ext = path.extname(filePath).toLowerCase()
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    if (filePath === path.join(webRoot, 'index.html')) sendIndex(res, webRoot)
    else sendFile(req, res, filePath, ext)
    return
  }

  // SPA 路由回退：无扩展名的路径统一回 index.html
  if (!ext && (req.method === 'GET' || req.method === 'HEAD')) {
    sendIndex(res, webRoot)
    return
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end('Not Found')
}

/**
 * 启动本地服务。失败（端口占用 / 前端产物缺失）时 reject，由主进程弹窗提示。
 * @param {{ port: number, webRoot: string }} options
 * @returns {Promise<import('http').Server>}
 */
function startServer({ port, webRoot }) {
  const root = path.resolve(webRoot)
  if (!fs.existsSync(path.join(root, 'index.html'))) {
    return Promise.reject(new Error(`前端产物不存在：${root}（请先执行 npm run prepare:web）`))
  }

  const server = http.createServer((req, res) => {
    if ((req.url || '').split('?')[0] === '/api/webdav') {
      handleWebdavProxy(req, res)
      return
    }
    const rule = matchRule(req.url || '/')
    if (rule) {
      proxyRequest(req, res, rule)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Method Not Allowed')
      return
    }
    handleStatic(req, res, root)
  })

  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err)
    server.once('error', onError)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError)
      server.on('error', (err) => console.error('[tianling] 本地服务错误：', err))
      resolve(server)
    })
  })
}

module.exports = { startServer }
