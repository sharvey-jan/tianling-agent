/**
 * 极简 WebDAV 客户端：检测连接、创建目录、上传/下载加密知识包。
 * 桌面客户端经本地 /api/webdav 转发（规避浏览器跨域）；浏览器环境直接请求，
 * 需要 WebDAV 服务自身允许 CORS。
 */
export interface WebDavConfig {
  baseUrl: string
  username: string
  password: string
  dir: string
}

export function isDesktopHost(): boolean {
  return typeof window !== 'undefined' && !!(window as unknown as { __TIANLING_DESKTOP__?: boolean }).__TIANLING_DESKTOP__
}

export function webdavFileUrl(cfg: WebDavConfig, name: string): string {
  const base = cfg.baseUrl.trim().replace(/\/+$/, '')
  const dir = (cfg.dir || '').trim().replace(/^\/+|\/+$/g, '')
  const parts = [base]
  if (dir) parts.push(dir)
  if (name) parts.push(name)
  return parts.join('/')
}

function authHeader(cfg: WebDavConfig): Record<string, string> {
  if (!cfg.username && !cfg.password) return {}
  const bytes = new TextEncoder().encode(`${cfg.username}:${cfg.password}`)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return { Authorization: `Basic ${btoa(bin)}` }
}

async function davRequest(
  cfg: WebDavConfig,
  method: string,
  url: string,
  body?: BodyInit,
  extra?: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = { ...authHeader(cfg), ...(extra || {}) }
  if (isDesktopHost()) {
    return fetch('/api/webdav', {
      method,
      headers: { ...headers, 'X-WebDAV-Target': url },
      body,
      signal,
    })
  }
  return fetch(url, { method, headers, body, signal })
}

/** 检测 WebDAV 是否可访问（PROPFIND 根目录）。 */
export async function testWebdav(cfg: WebDavConfig): Promise<void> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 8000)
  try {
    const body = '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>'
    const res = await davRequest(
      cfg,
      'PROPFIND',
      cfg.baseUrl.trim(),
      body,
      { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      controller.signal,
    )
    if (!(res.ok || res.status === 207)) throw new Error(`连接失败（HTTP ${res.status}）`)
  } finally {
    window.clearTimeout(timer)
  }
}

async function ensureDir(cfg: WebDavConfig): Promise<void> {
  const dir = (cfg.dir || '').trim().replace(/^\/+|\/+$/g, '')
  if (!dir) return
  const url = webdavFileUrl({ ...cfg, dir: '' }, dir)
  const res = await davRequest(cfg, 'MKCOL', url)
  // 405 = 已存在；301/302 视为可继续
  if (![201, 204, 301, 302, 405].includes(res.status)) {
    throw new Error(`创建远程目录失败（HTTP ${res.status}）`)
  }
}

export async function uploadPack(cfg: WebDavConfig, name: string, blob: Blob): Promise<void> {
  await ensureDir(cfg)
  const res = await davRequest(cfg, 'PUT', webdavFileUrl(cfg, name), blob, {
    'Content-Type': 'application/json; charset=utf-8',
  })
  if (!res.ok) throw new Error(`上传失败（HTTP ${res.status}）`)
}

/** 下载远端知识包；不存在时返回 null。 */
export async function downloadPack(cfg: WebDavConfig, name: string): Promise<Blob | null> {
  const res = await davRequest(cfg, 'GET', webdavFileUrl(cfg, name))
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`)
  return res.blob()
}

export interface RemoteInfo {
  size: number
  modified: string
}

/** 读取远端文件的大小与修改时间；文件不存在时返回 null。 */
export async function remoteInfo(cfg: WebDavConfig, name: string): Promise<RemoteInfo | null> {
  const body =
    '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><getcontentlength/><getlastmodified/></prop></propfind>'
  const res = await davRequest(cfg, 'PROPFIND', webdavFileUrl(cfg, name), body, {
    Depth: '0',
    'Content-Type': 'application/xml; charset=utf-8',
  })
  if (res.status === 404) return null
  if (!(res.ok || res.status === 207)) throw new Error(`获取远端信息失败（HTTP ${res.status}）`)
  const xml = await res.text()
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    const text = (local: string): string => {
      const els = doc.getElementsByTagName('*')
      for (let i = 0; i < els.length; i++) {
        if (els[i].localName === local) return els[i].textContent || ''
      }
      return ''
    }
    const size = Number(text('getcontentlength') || 0)
    return { size: Number.isFinite(size) ? size : 0, modified: text('getlastmodified') }
  } catch {
    return { size: 0, modified: '' }
  }
}
