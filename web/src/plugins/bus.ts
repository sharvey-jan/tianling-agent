import type { PluginTab } from './types'

/**
 * 轻量事件总线：用 window CustomEvent 解耦插件运行时与 App/ChatPanel。
 * 下一阶段由 App/ChatPanel 订阅这些事件完成接线。
 */

const EV_INSERT_TEXT = 'tianling:plugin:insert-text'
const EV_NAVIGATE = 'tianling:plugin:navigate'

export interface InsertTextDetail {
  text: string
  submit: boolean
}

export interface NavigateDetail {
  tab: PluginTab
}

export function emitInsertText(text: string, submit = false): void {
  window.dispatchEvent(new CustomEvent<InsertTextDetail>(EV_INSERT_TEXT, { detail: { text, submit: !!submit } }))
}

export function onInsertText(cb: (text: string, submit: boolean) => void): () => void {
  const handler = (ev: Event) => {
    const d = (ev as CustomEvent<InsertTextDetail>).detail
    cb(d?.text ?? '', !!d?.submit)
  }
  window.addEventListener(EV_INSERT_TEXT, handler)
  return () => window.removeEventListener(EV_INSERT_TEXT, handler)
}

export function emitNavigate(tab: PluginTab): void {
  window.dispatchEvent(new CustomEvent<NavigateDetail>(EV_NAVIGATE, { detail: { tab } }))
}

export function onNavigate(cb: (tab: PluginTab) => void): () => void {
  const handler = (ev: Event) => {
    const d = (ev as CustomEvent<NavigateDetail>).detail
    if (d?.tab) cb(d.tab)
  }
  window.addEventListener(EV_NAVIGATE, handler)
  return () => window.removeEventListener(EV_NAVIGATE, handler)
}
