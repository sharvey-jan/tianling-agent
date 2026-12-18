/**
 * 插件 manifest 校验与清洗：安装、加载持久化数据、从模型回复提取时共用。
 *
 * 关键上限：id 需匹配 /^[a-z][a-z0-9._-]{2,48}$/（小写字母开头，3–49 位）；
 * 贡献点总数 ≤ 20，声明式 blocks 节点数（含 row 递归）≤ 200，html 型 UI ≤ 400KB；
 * 单个 insertText 文本 ≤ 20000 字；accent 仅接受 #RRGGBB；
 * network 需 net 权限且域名 ≤ 50 个，tasks 需 tasks 权限且任务 ≤ 20 个（规则见 taskdef.ts）。
 *
 * sanitizeHtml 只做保守过滤（移除外链 <script src>、iframe/object/embed、javascript: 链接），
 * 真正的隔离依赖 PluginFrame 的 sandbox iframe，不能单独作为安全边界。
 */
import { BACKGROUND_IMAGE_RE, MAX_BACKGROUND_CHARS } from './layout'
import { MAX_TASKS_PER_PLUGIN, validateTaskDef } from './taskdef'
import {
  PLUGIN_PERMISSIONS,
  PLUGIN_TABS,
  type PluginAction,
  type PluginBlock,
  type PluginComposerAction,
  type PluginContributes,
  type PluginFloating,
  type PluginManifest,
  type PluginMessageAction,
  type PluginNavPage,
  type PluginNetwork,
  type PluginPermission,
  type PluginTaskDef,
  type PluginUI,
} from './types'

const ID_RE = /^[a-z][a-z0-9._-]{2,48}$/
const ACCENT_RE = /^#[0-9a-fA-F]{6}$/
const MAX_CONTRIBUTIONS = 20
const MAX_HTML_CHARS = 400 * 1024
const MAX_BLOCKS = 200
const MAX_INSERT_TEXT = 20000
const MAX_HOSTS = 50
/** 域名白名单条目：主机名（可带端口），或以 *. 开头的通配（匹配任意子域）。 */
const HOST_RE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/i

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function fail(msg: string): never {
  throw new Error(msg)
}

function needString(v: unknown, path: string, allowEmpty = false): string {
  if (typeof v !== 'string') fail(`${path} 必须是字符串`)
  if (!allowEmpty && !v.trim()) fail(`${path} 不能为空`)
  return v
}

function optionalString(v: unknown, path: string): string | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'string') fail(`${path} 必须是字符串`)
  return v
}

function optionalBoolean(v: unknown, path: string): boolean | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'boolean') fail(`${path} 必须是布尔值`)
  return v
}

function optionalNumber(v: unknown, path: string, min?: number, max?: number): number | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${path} 必须是数字`)
  if (min !== undefined && v < min) fail(`${path} 不能小于 ${min}`)
  if (max !== undefined && v > max) fail(`${path} 不能大于 ${max}`)
  return v
}

/** 背景图地址：空串表示清除；非空必须是 http(s) 或 data:image 且不超过 4MB。 */
function optionalBackgroundImage(v: unknown, path: string): string | undefined {
  const s = optionalString(v, path)
  if (s === undefined || !s.trim()) return undefined
  if (!BACKGROUND_IMAGE_RE.test(s)) fail(`${path} 仅支持 http(s) 链接或 data:image 数据地址`)
  if (s.length > MAX_BACKGROUND_CHARS) fail(`${path} 不能超过 4MB`)
  return s
}

function needArray(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) fail(`${path} 必须是数组`)
  return v
}

function optionalArray(v: unknown, path: string): unknown[] {
  if (v === undefined) return []
  return needArray(v, path)
}

function validateAction(raw: unknown, path: string): PluginAction {
  if (!isRecord(raw)) fail(`${path} 必须是动作对象`)
  switch (raw.type) {
    case 'insertText': {
      const text = needString(raw.text, `${path}.text`, true)
      if (text.length > MAX_INSERT_TEXT) fail(`${path}.text 不能超过 ${MAX_INSERT_TEXT} 字`)
      optionalBoolean(raw.submit, `${path}.submit`)
      break
    }
    case 'notify':
      needString(raw.message, `${path}.message`)
      break
    case 'kbSearch':
      needString(raw.query, `${path}.query`)
      optionalNumber(raw.topK, `${path}.topK`, 1, 50)
      break
    case 'kbIngest':
      needString(raw.title, `${path}.title`)
      needString(raw.text, `${path}.text`, true)
      break
    case 'setSkill':
      needString(raw.name, `${path}.name`)
      if (typeof raw.enabled !== 'boolean') fail(`${path}.enabled 必须是布尔值`)
      break
    case 'switchTab':
      if (typeof raw.tab !== 'string' || !PLUGIN_TABS.includes(raw.tab as never)) {
        fail(`${path}.tab 必须是 ${PLUGIN_TABS.join(' / ')} 之一`)
      }
      break
    case 'setLayout':
      optionalNumber(raw.sidebarWidth, `${path}.sidebarWidth`)
      optionalNumber(raw.contentWidth, `${path}.contentWidth`)
      optionalString(raw.accent, `${path}.accent`)
      optionalBoolean(raw.sidebarCollapsed, `${path}.sidebarCollapsed`)
      optionalBackgroundImage(raw.backgroundImage, `${path}.backgroundImage`)
      optionalNumber(raw.backgroundOpacity, `${path}.backgroundOpacity`, 0, 1)
      break
    default:
      fail(`${path}.type 不支持的动作类型：${String(raw.type)}`)
  }
  return raw as PluginAction
}

function validateBlock(raw: unknown, path: string): PluginBlock {
  if (!isRecord(raw)) fail(`${path} 必须是块对象`)
  switch (raw.type) {
    case 'heading': {
      needString(raw.text, `${path}.text`)
      if (raw.level !== undefined && raw.level !== 1 && raw.level !== 2 && raw.level !== 3) {
        fail(`${path}.level 必须是 1 / 2 / 3`)
      }
      break
    }
    case 'text':
      needString(raw.text, `${path}.text`, true)
      break
    case 'list': {
      const items = needArray(raw.items, `${path}.items`)
      items.forEach((it, i) => needString(it, `${path}.items[${i}]`, true))
      optionalBoolean(raw.ordered, `${path}.ordered`)
      break
    }
    case 'table': {
      const head = needArray(raw.head, `${path}.head`)
      head.forEach((h, i) => needString(h, `${path}.head[${i}]`, true))
      const rows = needArray(raw.rows, `${path}.rows`)
      rows.forEach((row, ri) => {
        const cells = needArray(row, `${path}.rows[${ri}]`)
        cells.forEach((c, ci) => needString(c, `${path}.rows[${ri}][${ci}]`, true))
      })
      break
    }
    case 'code':
      needString(raw.text, `${path}.text`, true)
      optionalString(raw.lang, `${path}.lang`)
      break
    case 'divider':
      break
    case 'input':
      needString(raw.id, `${path}.id`)
      optionalString(raw.label, `${path}.label`)
      optionalString(raw.placeholder, `${path}.placeholder`)
      optionalBoolean(raw.multiline, `${path}.multiline`)
      optionalString(raw.value, `${path}.value`)
      break
    case 'button': {
      needString(raw.label, `${path}.label`)
      if (raw.variant !== undefined && raw.variant !== 'primary' && raw.variant !== 'ghost') {
        fail(`${path}.variant 必须是 primary / ghost`)
      }
      validateAction(raw.action, `${path}.action`)
      break
    }
    case 'row': {
      const blocks = needArray(raw.blocks, `${path}.blocks`)
      blocks.forEach((b, i) => validateBlock(b, `${path}.blocks[${i}]`))
      break
    }
    default:
      fail(`${path}.type 不支持的块类型：${String(raw.type)}`)
  }
  return raw as PluginBlock
}

function countBlockNodes(blocks: unknown[]): number {
  let n = blocks.length
  for (const b of blocks) {
    if (isRecord(b) && b.type === 'row' && Array.isArray(b.blocks)) n += countBlockNodes(b.blocks)
  }
  return n
}

function validateUI(raw: unknown, path: string): PluginUI {
  if (!isRecord(raw)) fail(`${path} 必须是 ui 对象`)
  optionalNumber(raw.height, `${path}.height`, 1)
  if (raw.type === 'blocks') {
    const blocks = needArray(raw.blocks, `${path}.blocks`)
    if (!blocks.length) fail(`${path}.blocks 不能为空`)
    blocks.forEach((b, i) => validateBlock(b, `${path}.blocks[${i}]`))
    const total = countBlockNodes(blocks)
    if (total > MAX_BLOCKS) fail(`${path}.blocks 节点数不能超过 ${MAX_BLOCKS} 个（当前 ${total}）`)
    return raw as unknown as PluginUI
  }
  if (raw.type === 'html') {
    const html = needString(raw.html, `${path}.html`)
    if (html.length > MAX_HTML_CHARS) fail(`${path}.html 不能超过 400KB（当前 ${(html.length / 1024).toFixed(1)}KB）`)
    return raw as unknown as PluginUI
  }
  fail(`${path}.type 必须是 blocks / html`)
}

/** 网络声明：必须先申请 net 权限；allowedHosts 逐项校验并去重、归一化为小写。 */
function validateNetwork(raw: unknown, permissions: PluginPermission[]): PluginNetwork | undefined {
  if (raw === undefined) return undefined
  if (!permissions.includes('net')) fail('声明 network 需要申请 net 权限')
  if (!isRecord(raw)) fail('network 必须是对象')
  const out: PluginNetwork = {}
  if (raw.allowedHosts !== undefined) {
    const hosts = needArray(raw.allowedHosts, 'network.allowedHosts')
    if (hosts.length > MAX_HOSTS) fail(`network.allowedHosts 不能超过 ${MAX_HOSTS} 个`)
    const list: string[] = []
    hosts.forEach((h, i) => {
      const host = needString(h, `network.allowedHosts[${i}]`).trim().toLowerCase()
      if (!HOST_RE.test(host)) fail(`network.allowedHosts[${i}] 不是合法域名：${String(h)}`)
      if (!list.includes(host)) list.push(host)
    })
    out.allowedHosts = list
  }
  return out
}

/** 后台任务声明：必须先申请 tasks 权限；任务 id 在清单内唯一。 */
function validateTasks(raw: unknown, permissions: PluginPermission[]): PluginTaskDef[] | undefined {
  if (raw === undefined) return undefined
  if (!permissions.includes('tasks')) fail('声明 tasks 需要申请 tasks 权限')
  const list = needArray(raw, 'tasks')
  if (list.length > MAX_TASKS_PER_PLUGIN) fail(`tasks 不能超过 ${MAX_TASKS_PER_PLUGIN} 个`)
  const ids = new Set<string>()
  return list.map((item, i) => {
    const res = validateTaskDef(item, `tasks[${i}]`)
    if (!res.ok) fail(res.error)
    if (ids.has(res.def.id)) fail(`tasks[${i}].id 与其它任务重复：${res.def.id}`)
    ids.add(res.def.id)
    return res.def
  })
}

export type ManifestValidation =
  | { ok: true; manifest: PluginManifest }
  | { ok: false; error: string }

/**
 * 校验插件 manifest。raw 可以是对象或 JSON 字符串。
 * 返回规范化后的 manifest 或中文错误信息，不抛异常。
 */
export function validateManifest(raw: unknown): ManifestValidation {
  try {
    let data: unknown = raw
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw)
      } catch {
        return { ok: false, error: '插件清单不是合法的 JSON 文本' }
      }
    }
    if (!isRecord(data)) return { ok: false, error: '插件清单必须是 JSON 对象' }

    const idRaw = needString(data.id, 'id')
    const id = idRaw.trim()
    if (!ID_RE.test(id)) {
      return { ok: false, error: '插件 id 格式不合法：需以小写字母开头，长度 3-49，仅含小写字母、数字、点、下划线或连字符' }
    }
    const name = needString(data.name, 'name').trim()
    const version = needString(data.version, 'version').trim()
    const description = needString(data.description, 'description').trim()
    const author = optionalString(data.author, 'author')?.trim() || undefined
    const icon = optionalString(data.icon, 'icon')?.trim() || undefined

    if (!Array.isArray(data.permissions)) return { ok: false, error: '插件清单缺少必填字段 permissions（权限数组）' }
    const permissions: PluginPermission[] = []
    data.permissions.forEach((p, i) => {
      if (typeof p !== 'string' || !(PLUGIN_PERMISSIONS as readonly string[]).includes(p)) {
        fail(`permissions[${i}] 不是支持的权限：${String(p)}`)
      }
      permissions.push(p as PluginPermission)
    })

    if (!isRecord(data.contributes)) return { ok: false, error: '插件清单缺少必填字段 contributes（贡献点）' }
    const c = data.contributes

    const navPagesRaw = optionalArray(c.navPages, 'contributes.navPages')
    const floatingRaw = optionalArray(c.floating, 'contributes.floating')
    const composerRaw = optionalArray(c.composerActions, 'contributes.composerActions')
    const messageRaw = optionalArray(c.messageActions, 'contributes.messageActions')

    const total = navPagesRaw.length + floatingRaw.length + composerRaw.length + messageRaw.length
    if (total === 0) return { ok: false, error: '插件至少需要一个贡献点（navPages / floating / composerActions / messageActions）' }
    if (total > MAX_CONTRIBUTIONS) return { ok: false, error: `插件贡献点总数不能超过 ${MAX_CONTRIBUTIONS} 个（当前 ${total}）` }

    const navPages: PluginNavPage[] = navPagesRaw.map((item, i) => {
      const path = `contributes.navPages[${i}]`
      if (!isRecord(item)) fail(`${path} 必须是对象`)
      needString(item.id, `${path}.id`)
      needString(item.title, `${path}.title`)
      optionalString(item.icon, `${path}.icon`)
      validateUI(item.ui, `${path}.ui`)
      return item as unknown as PluginNavPage
    })

    const floating: PluginFloating[] = floatingRaw.map((item, i) => {
      const path = `contributes.floating[${i}]`
      if (!isRecord(item)) fail(`${path} 必须是对象`)
      needString(item.id, `${path}.id`)
      needString(item.title, `${path}.title`)
      optionalNumber(item.width, `${path}.width`, 1)
      optionalNumber(item.height, `${path}.height`, 1)
      optionalNumber(item.x, `${path}.x`)
      optionalNumber(item.y, `${path}.y`)
      validateUI(item.ui, `${path}.ui`)
      return item as unknown as PluginFloating
    })

    const composerActions: PluginComposerAction[] = composerRaw.map((item, i) => {
      const path = `contributes.composerActions[${i}]`
      if (!isRecord(item)) fail(`${path} 必须是对象`)
      needString(item.id, `${path}.id`)
      needString(item.label, `${path}.label`)
      optionalString(item.icon, `${path}.icon`)
      validateAction(item.action, `${path}.action`)
      return item as unknown as PluginComposerAction
    })

    const messageActions: PluginMessageAction[] = messageRaw.map((item, i) => {
      const path = `contributes.messageActions[${i}]`
      if (!isRecord(item)) fail(`${path} 必须是对象`)
      needString(item.id, `${path}.id`)
      optionalString(item.label, `${path}.label`)
      optionalString(item.icon, `${path}.icon`)
      validateAction(item.action, `${path}.action`)
      return item as unknown as PluginMessageAction
    })

    let styles: PluginContributes['styles']
    if (c.styles !== undefined) {
      if (!isRecord(c.styles)) fail('contributes.styles 必须是对象')
      optionalNumber(c.styles.sidebarWidth, 'contributes.styles.sidebarWidth')
      optionalNumber(c.styles.contentWidth, 'contributes.styles.contentWidth')
      const accent = optionalString(c.styles.accent, 'contributes.styles.accent')
      if (accent !== undefined && !ACCENT_RE.test(accent)) {
        fail('contributes.styles.accent 必须是 #RRGGBB 格式')
      }
      optionalBoolean(c.styles.sidebarCollapsed, 'contributes.styles.sidebarCollapsed')
      optionalBackgroundImage(c.styles.backgroundImage, 'contributes.styles.backgroundImage')
      optionalNumber(c.styles.backgroundOpacity, 'contributes.styles.backgroundOpacity', 0, 1)
      styles = c.styles as PluginContributes['styles']
    }

    const contributes: PluginContributes = {}
    if (navPages.length) contributes.navPages = navPages
    if (floating.length) contributes.floating = floating
    if (composerActions.length) contributes.composerActions = composerActions
    if (messageActions.length) contributes.messageActions = messageActions
    if (styles) contributes.styles = styles

    const network = validateNetwork(data.network, permissions)
    const tasks = validateTasks(data.tasks, permissions)

    const manifest: PluginManifest = { id, name, version, description, permissions, contributes }
    if (author) manifest.author = author
    if (icon) manifest.icon = icon
    if (network) manifest.network = network
    if (tasks) manifest.tasks = tasks
    return { ok: true, manifest }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 保守过滤 html 型插件的自定义 HTML：
 * - 移除外链 <script src>（禁止网络脚本加载），保留内联 <script>（沙箱 iframe 内运行）
 * - 移除 iframe / object / embed
 * - 去掉 javascript: 协议链接
 */
export function sanitizeHtml(html: string): string {
  return String(html ?? '')
    .replace(/<script\b[^>]*\ssrc\s*=[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\ssrc\s*=[^>]*>/gi, '')
    .replace(/<(iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(iframe|object|embed)\b[^>]*\/?>/gi, '')
    .replace(/\s(href|src)\s*=\s*(['"])\s*javascript:[^'"]*\2/gi, ' $1="#"')
    .replace(/\s(href|src)\s*=\s*javascript:[^\s>]*/gi, ' $1="#"')
}

/** 列表展示用摘要，如「2 个页面 · 1 个悬浮窗 · 3 个按钮」。 */
export function manifestSummary(m: PluginManifest): string {
  const c = m.contributes ?? {}
  const parts: string[] = []
  if (c.navPages?.length) parts.push(`${c.navPages.length} 个页面`)
  if (c.floating?.length) parts.push(`${c.floating.length} 个悬浮窗`)
  if (c.composerActions?.length) parts.push(`${c.composerActions.length} 个按钮`)
  if (c.messageActions?.length) parts.push(`${c.messageActions.length} 个消息动作`)
  if (m.tasks?.length) parts.push(`${m.tasks.length} 个后台任务`)
  return parts.length ? parts.join(' · ') : '无贡献点'
}
