/* ============================================================
   天灵 PWA Service Worker（手写，无构建步骤，位于 public/ 原样发布）
   策略：
   - install 预缓存应用外壳固定资源（index.html、内核 main.wasm、wasm_exec.js、图标等）
   - 构建产物 hashed assets（/assets/*）URL 不可预知，由页面在加载后通过
     postMessage 把本次用到的同源资源清单发来补缓存（见 main.ts）
   - fetch：同源 GET 且非 /api/ 一律 stale-while-revalidate——先回缓存保证
     离线可用，同时后台拉新版本；跨域 / 非 GET / 推理代理请求直接放过
   - activate：按版本号清理旧缓存
   ============================================================ */
const VERSION = 'v1'
const CACHE = `tianling-shell-${VERSION}`

/* public/ 下无 hash 的固定资源。'./' 相对 sw.js 所在的站点根。 */
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './main.wasm',
  './wasm_exec.js',
  './color-logo.png',
  './light-logo.png',
  './dark-logo.png',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE && k.startsWith('tianling-'))
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  // 跨域直接放过（推理、搜索等均由 Go 内核发起，不经 SW）
  if (url.origin !== self.location.origin) return
  // 推理/搜索代理等动态请求永不缓存
  if (url.pathname.startsWith('/api/')) return

  // stale-while-revalidate：先回缓存（离线可用），后台拉新版本入缓存
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req)
      const refresh = fetch(req)
        .then((resp) => {
          if (resp && resp.ok) cache.put(req, resp.clone())
          return resp
        })
        .catch(() => null)
      if (cached) return cached
      // 缓存未命中：等网络结果；导航请求失败则退回外壳首页
      const fresh = await refresh
      if (fresh) return fresh
      if (req.mode === 'navigate') {
        const shell =
          (await cache.match('./index.html')) || (await cache.match('./'))
        if (shell) return shell
      }
      return new Response('', { status: 504, statusText: 'Offline' })
    }),
  )
})

// 页面把本次加载用到的同源资源清单发来，补进预缓存（hashed assets）
self.addEventListener('message', (event) => {
  const msg = event.data
  if (!msg || msg.type !== 'cache-urls' || !Array.isArray(msg.urls)) return
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      await Promise.all(
        msg.urls.map(async (u) => {
          try {
            if (await cache.match(u)) return
            const resp = await fetch(u)
            if (resp && resp.ok && resp.type === 'basic') {
              await cache.put(u, resp)
            }
          } catch {
            /* 单个资源补缓存失败可忽略，下次在线访问重试 */
          }
        }),
      )
      const clients = await self.clients.matchAll()
      for (const client of clients) {
        client.postMessage({ type: 'shell-cached' })
      }
    }),
  )
})
