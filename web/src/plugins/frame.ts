/**
 * 把桥接脚本注入插件 HTML 的最前面，保证插件自身的 <script> 执行时
 * window.tianlingPlugin 已经存在（之前注入到 </body> 前，解析期调用会抛
 * TypeError: Cannot read properties of undefined）。
 *
 * 注入优先级：<head> 开头 → <html> 开头 → 整体前置。
 */
export function injectBridge(html: string, bridge: string): string {
  const headOpen = /<head\b[^>]*>/i
  if (headOpen.test(html)) return html.replace(headOpen, (m) => `${m}\n${bridge}`)
  const htmlOpen = /<html\b[^>]*>/i
  if (htmlOpen.test(html)) return html.replace(htmlOpen, (m) => `${m}\n${bridge}`)
  return `${bridge}\n${html}`
}
