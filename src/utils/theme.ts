import { ref } from 'vue'

export type Theme = 'light' | 'dark'

/** 当前主题（响应式），跟随系统变化，可用 ?theme=light|dark 强制指定。 */
export const theme = ref<Theme>(
  (document.documentElement.dataset.theme as Theme) || 'light',
)

let inited = false
/** 用户手动切换后，不再被系统主题变化覆盖 */
let manual = false

export function applyTheme(next: Theme): void {
  theme.value = next
  document.documentElement.dataset.theme = next
}

/** 手动在深色 / 浅色主题之间切换。 */
export function toggleTheme(): void {
  manual = true
  applyTheme(theme.value === 'dark' ? 'light' : 'dark')
}

/** 初始化主题监听：与 index.html 内联脚本保持同一规则。 */
export function initTheme(): void {
  if (inited) return
  inited = true
  const mql = window.matchMedia('(prefers-color-scheme: dark)')
  const apply = () => {
    if (manual) return
    const forced = new URLSearchParams(location.search).get('theme')
    applyTheme(
      forced === 'dark' || forced === 'light'
        ? forced
        : mql.matches
          ? 'dark'
          : 'light',
    )
  }
  mql.addEventListener('change', apply)
  apply()
}
