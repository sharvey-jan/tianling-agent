/**
 * 插件网络请求（渲染层）：域名白名单 + 首次授权
 * - manifest.network.allowedHosts 非空 → 强制白名单，用户无法越权放行
 * - 否则逐域名首次弹确认，同意后写入 kv（plugin:<id>:net:hosts），可在插件管理中撤销
 * - 桌面端交给主进程用 Node fetch 执行（避开 CORS）；浏览器端退回 fetch（受同源 / CORS 限制）
 */
import { kvGet, kvSet } from '../wasm/idb'
import { useConfirmStore } from '../stores/confirm'
import type { PluginManifest } from './types'

export interface PluginFetchInput {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
}

export interface PluginFetchResult {
  ok: boolean
  status: number
  statusText: string
  headers: Record<string, string>
  body: string
  finalUrl: string
}

const HOSTS_KEY = (pluginId: string) => `plugin:${pluginId}:net:hosts`
const HOST_RE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/i
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
const MAX_HEADERS = 30

/** 域名是否在白名单内：精确匹配（条目带端口时端口也要一致），或 *.example.com 匹配任意子域。 */
export function isHostAllowed(url: URL, allowed: readonly string[]): boolean {
  const host = url.hostname.toLowerCase()
  return allowed.some((entry) => {
    const idx = entry.lastIndexOf(':')
    const name = (idx > 0 ? entry.slice(0, idx) : entry).toLowerCase()
    const port = idx > 0 ? entry.slice(idx + 1) : ''
    if (port && port !== url.port) return false
    if (name.startsWith('*.')) {
      const suffix = name.slice(1)
      return host.endsWith(suffix) && host.length > suffix.length
    }
    return host === name
  })
}

/** 用户已同意访问的域名（manifest 未声明白名单时生效）。 */
export async function getApprovedHosts(pluginId: string): Promise<string[]> {
  try {
    const raw = await kvGet(HOSTS_KEY(pluginId))
    if (!raw) return []
    const data = JSON.parse(raw)
    return Array.isArray(data) ? data.filter((h): h is string => typeof h === 'string' && HOST_RE.test(h)) : []
  } catch {
    return []
  }
}

export async function setApprovedHosts(pluginId: string, hosts: string[]): Promise<void> {
  const list = [...new Set(hosts.map((h) => String(h ?? '').trim().toLowerCase()).filter((h) => HOST_RE.test(h)))]
  await kvSet(HOSTS_KEY(pluginId), JSON.stringify(list))
}

function sanitizeHeaders(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('参数 headers 必须是对象')
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > MAX_HEADERS) throw new Error(`headers 不能超过 ${MAX_HEADERS} 项`)
  const out: Record<string, string> = {}
  for (const [k, v] of entries) {
    if (typeof v !== 'string') throw new Error(`headers.${k} 必须是字符串`)
    out[k] = v
  }
  return out
}

/**
 * 发起一次插件网络请求：先按 manifest 白名单 / 用户授权校验域名，再交给宿主执行。
 * 域名未获授权时抛中文错误；用户拒绝同样抛错。
 */
export async function pluginFetch(manifest: PluginManifest, input: PluginFetchInput): Promise<PluginFetchResult> {
  let url: URL
  try {
    url = new URL(String(input.url ?? '').trim())
  } catch {
    throw new Error('参数 url 不是合法的 URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('仅支持 http / https 请求')

  const method = String(input.method || 'GET').toUpperCase()
  if (!METHODS.has(method)) throw new Error(`不支持的请求方法：${method}`)
  const headers = sanitizeHeaders(input.headers)
  let body = input.body === undefined || input.body === null ? undefined : String(input.body)
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) body = undefined

  const declared = manifest.network?.allowedHosts ?? []
  let allowed: string[]
  if (declared.length) {
    if (!isHostAllowed(url, declared)) throw new Error(`域名 ${url.hostname} 不在插件声明的白名单内`)
    allowed = [...declared]
  } else {
    const approved = await getApprovedHosts(manifest.id)
    if (!isHostAllowed(url, approved)) {
      const yes = await useConfirmStore().ask(
        '允许插件访问网络',
        `插件「${manifest.name}」请求访问 ${url.hostname}。允许后该域名不再询问；可随时在「插件开发 → 插件管理」中撤销。`,
      )
      if (!yes) throw new Error(`用户拒绝了插件对 ${url.hostname} 的访问`)
      approved.push(url.hostname.toLowerCase())
      await setApprovedHosts(manifest.id, approved)
    }
    allowed = approved
  }

  const host = typeof window !== 'undefined' ? window.__tlPlugin : undefined
  if (host?.available) {
    const res = await host.net(manifest.id, { url: url.toString(), method, headers, body, allowedHosts: allowed })
    if (!res.ok) throw new Error(res.error || '网络请求失败')
    const d = (res.data ?? {}) as Record<string, unknown>
    const status = Number(d.status) || 0
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: String(d.statusText ?? ''),
      headers: d.headers && typeof d.headers === 'object' ? (d.headers as Record<string, string>) : {},
      body: String(d.body ?? ''),
      finalUrl: String(d.finalUrl ?? url.toString()),
    }
  }

  // 浏览器环境：直接 fetch，跨域站点通常会被 CORS 拦截
  const res = await fetch(url.toString(), { method, headers, body, redirect: 'follow' })
  const text = await res.text()
  const outHeaders: Record<string, string> = {}
  res.headers.forEach((v, k) => {
    outHeaders[k] = v
  })
  return {
    ok: res.ok,
    status: res.status,
    statusText: res.statusText,
    headers: outHeaders,
    body: text,
    finalUrl: res.url || url.toString(),
  }
}
