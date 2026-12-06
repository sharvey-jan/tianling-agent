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

export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  'skills:read', 'kb:search', 'kb:ingest',
  'mcp:read', 'mcp:write',
  'chat:insert', 'chat:send',
  'storage', 'notify', 'layout',
]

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
}

export interface PluginEntry {
  manifest: PluginManifest
  enabled: boolean
  builtin?: boolean
  installedAt: number
}
