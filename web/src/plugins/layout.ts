/** 插件可调整的界面布局（CSS 变量侧）。 */
export interface PluginLayout {
  sidebarWidth?: number
  contentWidth?: number
  accent?: string
  sidebarCollapsed?: boolean
  /** 页面背景图：http(s) 链接或 data:image 数据地址。 */
  backgroundImage?: string
  /** 背景图不透明度 0–1；缺省视为 1。 */
  backgroundOpacity?: number
}

const SIDEBAR_MIN = 200
const SIDEBAR_MAX = 400
const CONTENT_MIN = 760
const CONTENT_MAX = 1400
const ACCENT_RE = /^#[0-9a-fA-F]{6}$/

/** 背景图地址只接受 http(s) 或 data:image，避免注入任意 CSS。 */
export const BACKGROUND_IMAGE_RE = /^(https?:\/\/|data:image\/)/i
/** 背景图上限 4MB（data URL 体积约为原图的 4/3）。 */
export const MAX_BACKGROUND_CHARS = 4 * 1024 * 1024

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)))

/** 规范化布局：数值 clamp 到安全区间，非法 accent 丢弃，未提供的字段不输出。 */
export function clampLayout(input: PluginLayout): PluginLayout {
  const out: PluginLayout = {}
  if (typeof input.sidebarWidth === 'number' && Number.isFinite(input.sidebarWidth)) {
    out.sidebarWidth = clamp(input.sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX)
  }
  if (typeof input.contentWidth === 'number' && Number.isFinite(input.contentWidth)) {
    out.contentWidth = clamp(input.contentWidth, CONTENT_MIN, CONTENT_MAX)
  }
  if (typeof input.accent === 'string' && ACCENT_RE.test(input.accent)) {
    out.accent = input.accent
  }
  if (typeof input.sidebarCollapsed === 'boolean') {
    out.sidebarCollapsed = input.sidebarCollapsed
  }
  if (typeof input.backgroundImage === 'string') {
    const img = input.backgroundImage.trim()
    if (img && img.length <= MAX_BACKGROUND_CHARS && BACKGROUND_IMAGE_RE.test(img)) {
      out.backgroundImage = img
    }
  }
  if (typeof input.backgroundOpacity === 'number' && Number.isFinite(input.backgroundOpacity)) {
    out.backgroundOpacity = Math.min(1, Math.max(0, Math.round(input.backgroundOpacity * 100) / 100))
  }
  return out
}
