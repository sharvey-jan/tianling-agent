/**
 * 插件文件访问（渲染层）：两套落点
 * - 相对路径 → 插件专属目录 userData/plugins/<pluginId>/（免审批，由主进程 plugin-host.js 兜底校验）
 * - 绝对路径 → 必须落在用户已授权目录内（kv 持久化），再走本机能力 __tlHost.run（按权限模式审批）
 *
 * 浏览器环境（无 window.__tlPlugin）一律拒绝；删除只允许在专属目录内进行。
 */
import { kvGet, kvSet } from '../wasm/idb'
import type { PluginManifest } from './types'

export interface PluginFsEntry {
  name: string
  path: string
  dir: boolean
  size?: number
  updatedAt?: string
}

const DIRS_KEY = (pluginId: string) => `plugin:${pluginId}:fs:dirs`

function bridge(): TianlingPluginBridge | undefined {
  return typeof window !== 'undefined' ? window.__tlPlugin : undefined
}

/** 桌面客户端才支持文件读写。 */
export function pluginFsSupported(): boolean {
  return !!bridge()?.available
}

function isWindows(): boolean {
  return bridge()?.platform === 'win32'
}

/** 是否为绝对路径（Windows 下以盘符或分隔符开头；POSIX 下以 / 开头）。 */
export function isAbsolutePath(input: string, isWin: boolean): boolean {
  const raw = String(input ?? '').trim()
  if (isWin) return /^[a-zA-Z]:/.test(raw) || /^[\\/]/.test(raw)
  return raw.startsWith('/')
}

function normalizeSegments(rest: string, sep: string, rooted: boolean): string {
  const parts: string[] = []
  for (const seg of rest.split(/[\\/]+/)) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length) parts.pop()
      else if (rooted) throw new Error('路径越界')
      else parts.push('..')
      continue
    }
    parts.push(seg)
  }
  return parts.join(sep)
}

/**
 * 规范化路径（仅用于授权目录的包含判断，不落盘）：
 * 绝对路径解析 `.` / `..` 并拒绝设备路径、UNC、无盘符的根路径；相对路径只做分段清理。
 */
export function normalizePath(input: string, isWin: boolean): string {
  const raw = String(input ?? '').trim()
  if (!raw) throw new Error('路径不能为空')
  if (raw.includes('\0')) throw new Error('路径包含非法字符')
  const sep = isWin ? '\\' : '/'
  if (!isWin) {
    if (!raw.startsWith('/')) return normalizeSegments(raw, sep, false)
    return '/' + normalizeSegments(raw.slice(1), sep, true)
  }
  if (/^\\\\[?.]\\/.test(raw)) throw new Error('不支持设备路径')
  const unc = /^\\\\([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]+|$)/.exec(raw)
  if (unc) return `\\\\${unc[1]}\\${unc[2]}\\` + normalizeSegments(raw.slice(unc[0].length), sep, true)
  const drive = /^([a-zA-Z]:)([\\/]|$)/.exec(raw)
  if (drive) {
    if (!drive[2]) throw new Error('不支持相对驱动器路径')
    return `${drive[1].toUpperCase()}\\` + normalizeSegments(raw.slice(drive[0].length), sep, true)
  }
  if (/^[a-zA-Z]:/.test(raw)) throw new Error('不支持相对驱动器路径')
  if (/^[\\/]/.test(raw)) throw new Error('不支持的路径格式')
  return normalizeSegments(raw, sep, false)
}

/** target 是否等于 dir 或位于 dir 之下（Windows 下忽略大小写）。 */
export function isInsideDir(dir: string, target: string, isWin: boolean): boolean {
  const d = normalizePath(dir, isWin)
  const t = normalizePath(target, isWin)
  const dd = isWin ? d.toLowerCase() : d
  const tt = isWin ? t.toLowerCase() : t
  if (dd === tt) return true
  const sep = isWin ? '\\' : '/'
  return tt.startsWith(dd.endsWith(sep) ? dd : dd + sep)
}

/** 读取插件已授权的本机目录列表（插件管理页维护）。 */
export async function getAuthorizedDirs(pluginId: string): Promise<string[]> {
  try {
    const raw = await kvGet(DIRS_KEY(pluginId))
    if (!raw) return []
    const data = JSON.parse(raw)
    return Array.isArray(data) ? data.filter((d): d is string => typeof d === 'string' && !!d.trim()) : []
  } catch {
    return []
  }
}

export async function setAuthorizedDirs(pluginId: string, dirs: string[]): Promise<void> {
  const list = [...new Set(dirs.map((d) => String(d ?? '').trim()).filter(Boolean))]
  await kvSet(DIRS_KEY(pluginId), JSON.stringify(list))
}

function needDesktop(): TianlingPluginBridge {
  const b = bridge()
  if (!b?.available) throw new Error('文件读写仅桌面客户端支持')
  return b
}

async function ownDir(manifest: PluginManifest, op: 'read' | 'write' | 'list' | 'remove', args: Record<string, unknown>): Promise<any> {
  const res = await needDesktop().fs(manifest.id, op, args)
  if (!res.ok) throw new Error(res.error || '文件操作失败')
  return res.data
}

async function assertAuthorized(manifest: PluginManifest, target: string): Promise<void> {
  const dirs = await getAuthorizedDirs(manifest.id)
  const isWin = isWindows()
  if (!dirs.some((d) => isInsideDir(d, target, isWin))) {
    throw new Error('该路径不在插件已授权的目录内，请先在「插件开发 → 插件管理」中授权目录')
  }
}

async function hostRun(op: 'read' | 'write' | 'list', args: Record<string, unknown>): Promise<HostRunResult> {
  const host = typeof window !== 'undefined' ? window.__tlHost : undefined
  if (!host?.available) throw new Error('文件读写仅桌面客户端支持')
  const res = await host.run(op, args)
  if (!res.ok) throw new Error(res.error || '文件操作失败')
  return res
}

function needPath(path: unknown): string {
  const p = String(path ?? '').trim()
  if (!p) throw new Error('参数 path 不能为空')
  return p
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : p
}

/** 读取文件：相对路径读专属目录，绝对路径读已授权目录。 */
export async function pluginRead(manifest: PluginManifest, path: unknown): Promise<{ path: string; content: string }> {
  const p = needPath(path)
  if (!isAbsolutePath(p, isWindows())) return ownDir(manifest, 'read', { path: p })
  await assertAuthorized(manifest, p)
  const res = await hostRun('read', { path: p })
  return { path: p, content: res.output }
}

/** 写入文件：相对路径写专属目录，绝对路径写已授权目录（自动创建缺失的父目录）。 */
export async function pluginWrite(manifest: PluginManifest, path: unknown, content: unknown): Promise<{ path: string; bytes: number }> {
  const p = needPath(path)
  const text = typeof content === 'string' ? content : String(content ?? '')
  if (!isAbsolutePath(p, isWindows())) return ownDir(manifest, 'write', { path: p, content: text })
  await assertAuthorized(manifest, p)
  const res = await hostRun('write', { path: p, content: text, createDirs: true })
  let bytes = 0
  try {
    bytes = Number(JSON.parse(res.output)?.bytes) || 0
  } catch {
    // 主进程未返回字节数时忽略
  }
  return { path: p, bytes }
}

/** 列目录：相对路径列专属目录（空串表示根），绝对路径列已授权目录（只列一层）。 */
export async function pluginList(
  manifest: PluginManifest,
  path?: unknown,
): Promise<{ path: string; entries: PluginFsEntry[]; truncated: boolean }> {
  const p = String(path ?? '').trim()
  if (!p || !isAbsolutePath(p, isWindows())) return ownDir(manifest, 'list', { path: p })
  await assertAuthorized(manifest, p)
  const res = await hostRun('list', { path: p, depth: 1 })
  let raw: unknown[] = []
  try {
    const data = JSON.parse(res.output)
    if (Array.isArray(data)) raw = data
  } catch {
    // 输出不是 JSON 时按空目录处理
  }
  const entries: PluginFsEntry[] = raw
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && typeof (e as Record<string, unknown>).path === 'string')
    .map((e) => {
      const full = e.path as string
      const item: PluginFsEntry = { name: baseName(full), path: full, dir: e.dir === true }
      if (!item.dir) {
        item.size = Number(e.size) || 0
        item.updatedAt = String(e.updatedAt ?? '')
      }
      return item
    })
  return { path: p, entries, truncated: res.truncated === true }
}

/** 删除文件或目录（连同子项）：仅限插件专属目录内的相对路径。 */
export async function pluginRemove(manifest: PluginManifest, path: unknown): Promise<{ path: string }> {
  const p = needPath(path)
  if (isAbsolutePath(p, isWindows())) throw new Error('删除操作仅限插件专属目录（相对路径）')
  return ownDir(manifest, 'remove', { path: p })
}
