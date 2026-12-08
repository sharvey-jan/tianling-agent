import { ref } from 'vue'
import { DEFAULT_SKIN, isSkinId, type SkinId } from '../config/skins'

export type Theme = 'light' | 'dark'
export type ThemeMode = 'system' | 'light' | 'dark'

const SKIN_KEY = 'tl:skin'
const MODE_KEY = 'tl:theme-mode'

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // 隐私模式等场景下存储不可用：仅在当前会话生效
  }
}

/** 当前明暗主题（响应式）。 */
export const theme = ref<Theme>((document.documentElement.dataset.theme as Theme) || 'light')

/** 当前皮肤（响应式），只影响配色，不影响功能。 */
export const skin = ref<SkinId>(
  isSkinId(document.documentElement.dataset.skin) ? (document.documentElement.dataset.skin as SkinId) : DEFAULT_SKIN,
)

/** 明暗模式：跟随系统 / 固定浅色 / 固定深色。 */
export const themeMode = ref<ThemeMode>('system')

let inited = false
/** 固定浅色/深色后，不再被系统主题变化覆盖 */
let manual = false

function systemTheme(): Theme {
  const forced = new URLSearchParams(location.search).get('theme')
  if (forced === 'dark' || forced === 'light') return forced
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function applyTheme(next: Theme): void {
  theme.value = next
  document.documentElement.dataset.theme = next
}

export function applySkin(next: SkinId): void {
  skin.value = next
  document.documentElement.dataset.skin = next
  writeStored(SKIN_KEY, next)
}

/** 选择皮肤（持久化）。 */
export function setSkin(next: SkinId): void {
  applySkin(next)
}

/** 设置明暗模式（持久化）；system 会立即跟随系统。 */
export function setThemeMode(next: ThemeMode): void {
  themeMode.value = next
  manual = next !== 'system'
  writeStored(MODE_KEY, next)
  applyTheme(next === 'system' ? systemTheme() : next)
}

/** 头部快捷切换：在浅色 / 深色之间切换，并记住选择。 */
export function toggleTheme(): void {
  setThemeMode(theme.value === 'dark' ? 'light' : 'dark')
}

/** 初始化主题与皮肤：与 index.html 内联脚本保持同一规则。 */
export function initTheme(): void {
  if (inited) return
  inited = true

  const storedSkin = readStored(SKIN_KEY)
  applySkin(isSkinId(storedSkin) ? storedSkin : DEFAULT_SKIN)

  const forced = new URLSearchParams(location.search).get('theme')
  const savedMode = readStored(MODE_KEY)

  if (forced === 'dark' || forced === 'light') {
    themeMode.value = forced
    manual = true
    applyTheme(forced)
    return
  }

  const mode: ThemeMode =
    savedMode === 'light' || savedMode === 'dark' || savedMode === 'system' ? savedMode : 'system'
  themeMode.value = mode
  manual = mode !== 'system'
  applyTheme(mode === 'system' ? systemTheme() : mode)

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!manual) applyTheme(systemTheme())
  })
}
