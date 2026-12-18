/**
 * 插件运行时类型定义。
 *
 * 插件 = JSON manifest（声明式 UI + 贡献点）+ 可选的自定义 HTML/JS
 * （运行在 sandbox="allow-scripts" 的 iframe 中，无同源权限）。
 *
 * 约定：button 的 action 字符串字段支持模板占位 `{{input:<id>}}`，
 * 由 PluginBlocks 渲染时用同层 input 的当前值替换；缺失的 key 替换为空串。
 */

/** 插件可申请的权限白名单（父窗口按此放行受限 API）。 */
export type PluginPermission =
  | 'skills:read' | 'kb:search' | 'kb:ingest'
  | 'mcp:read' | 'mcp:write'
  | 'chat:insert' | 'chat:send'
  | 'storage' | 'notify' | 'layout'
  | 'fs:read' | 'fs:write' | 'net' | 'tasks'

export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  'skills:read', 'kb:search', 'kb:ingest',
  'mcp:read', 'mcp:write',
  'chat:insert', 'chat:send',
  'storage', 'notify', 'layout',
  'fs:read', 'fs:write', 'net', 'tasks',
]

/**
 * 后台任务调度方式（三选一）：
 * - cron：5 段表达式「分 时 日 月 周」（本地时间，数字，0 或 7 均表示周日）
 * - everyMs：固定间隔（毫秒）
 * - at：一次性时间点（可被 Date 解析的字符串，如 2026-01-01T09:00:00）
 */
export type PluginTaskSchedule =
  | { cron: string }
  | { everyMs: number }
  | { at: string }

/**
 * 后台任务步骤：按顺序执行，失败即终止。
 * 带 id 的步骤会把输出记入变量，后续步骤可用 `{{<id>}}` 引用；
 * 所有字符串字段都支持内置变量 {{date}} / {{time}} / {{datetime}} / {{timestamp}}。
 */
export type PluginTaskStep =
  | { id?: string; type: 'http'; url: string; method?: string; headers?: Record<string, string>; body?: string }
  | { id?: string; type: 'notify'; message: string }
  | { id?: string; type: 'chat.insert'; text: string }
  | { id?: string; type: 'chat.send'; text: string }
  | { id?: string; type: 'storage.set'; key: string; value: string }
  | { id?: string; type: 'fs.read'; path: string }
  | { id?: string; type: 'fs.write'; path: string; content: string }
  | { id?: string; type: 'kb.ingest'; title: string; text: string }

export const PLUGIN_TASK_STEP_TYPES: readonly PluginTaskStep['type'][] = [
  'http', 'notify', 'chat.insert', 'chat.send', 'storage.set', 'fs.read', 'fs.write', 'kb.ingest',
]

/** 后台任务定义：可写在 manifest 的 tasks 里，也可由插件运行时通过 tasks.create 创建。 */
export interface PluginTaskDef {
  id: string
  name: string
  schedule: PluginTaskSchedule
  enabled?: boolean
  steps: PluginTaskStep[]
}

/** 网络权限声明：allowedHosts 非空时强制白名单；留空则由用户逐域名首次授权。 */
export interface PluginNetwork {
  allowedHosts?: string[]
}

/** 声明式 UI 支持的导航页签。 */
export type PluginTab = 'chat' | 'files' | 'kb' | 'skills' | 'mcp'

export const PLUGIN_TABS: readonly PluginTab[] = ['chat', 'files', 'kb', 'skills', 'mcp']

/**
 * 插件可执行的动作（按钮、composerAction、messageAction 共用）。
 *
 * 字符串字段（insertText.text / notify.message / kbSearch.query /
 * kbIngest.title、text）支持模板占位 `{{input:<id>}}`，
 * 由 PluginBlocks 在点击时用同层 input 的当前值替换；缺失 key 替换为空串。
 */
export type PluginAction =
  | { type: 'insertText'; text: string; submit?: boolean }
  | { type: 'notify'; message: string }
  | { type: 'kbSearch'; query: string; topK?: number }
  | { type: 'kbIngest'; title: string; text: string }
  | { type: 'setSkill'; name: string; enabled: boolean }
  | { type: 'switchTab'; tab: PluginTab }
  | {
      type: 'setLayout'
      sidebarWidth?: number
      contentWidth?: number
      accent?: string
      sidebarCollapsed?: boolean
      backgroundImage?: string
      backgroundOpacity?: number
    }

/** 声明式 UI 的基础块。row 可递归嵌套。 */
export type PluginBlock =
  | { type: 'heading'; text: string; level?: 1 | 2 | 3 }
  | { type: 'text'; text: string }
  | { type: 'list'; items: string[]; ordered?: boolean }
  | { type: 'table'; head: string[]; rows: string[][] }
  | { type: 'code'; text: string; lang?: string }
  | { type: 'divider' }
  | { type: 'input'; id: string; label?: string; placeholder?: string; multiline?: boolean; value?: string }
  | { type: 'button'; label: string; variant?: 'primary' | 'ghost'; action: PluginAction }
  | { type: 'row'; blocks: PluginBlock[] }

export interface PluginUI {
  type: 'blocks' | 'html'
  blocks?: PluginBlock[]
  html?: string
  height?: number
}

/** 内置图标名（未知名称由前端回退到默认图标）。 */
export type PluginIconName =
  | 'sparkles' | 'list' | 'database' | 'terminal'
  | 'clock' | 'book' | 'chart' | 'wand'

export const PLUGIN_ICON_NAMES: readonly PluginIconName[] = [
  'sparkles', 'list', 'database', 'terminal', 'clock', 'book', 'chart', 'wand',
]

export interface PluginNavPage {
  id: string
  title: string
  icon?: string
  ui: PluginUI
}

export interface PluginFloating {
  id: string
  title: string
  width?: number
  height?: number
  x?: number
  y?: number
  ui: PluginUI
}

export interface PluginComposerAction {
  id: string
  label: string
  icon?: string
  action: PluginAction
}

export interface PluginMessageAction {
  id: string
  label?: string
  icon?: string
  action: PluginAction
}

export interface PluginContributes {
  navPages?: PluginNavPage[]
  floating?: PluginFloating[]
  composerActions?: PluginComposerAction[]
  messageActions?: PluginMessageAction[]
  styles?: {
    sidebarWidth?: number
    contentWidth?: number
    accent?: string
    sidebarCollapsed?: boolean
    backgroundImage?: string
    backgroundOpacity?: number
  }
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author?: string
  icon?: string
  permissions: PluginPermission[]
  contributes: PluginContributes
  /** 网络声明（需 net 权限）：allowedHosts 非空时只允许访问这些域名。 */
  network?: PluginNetwork
  /** 声明式后台任务（需 tasks 权限）：由宿主调度器执行，插件界面关闭也能跑。 */
  tasks?: PluginTaskDef[]
}

export interface PluginEntry {
  manifest: PluginManifest
  enabled: boolean
  builtin?: boolean
  installedAt: number
}
