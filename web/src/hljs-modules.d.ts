/**
 * highlight.js 的语言子模块（lib/languages/*）不自带 .d.ts，
 * 用通配环境模块兜底；loader 的实际类型在 utils/hl.ts 中显式约束。
 */
declare module 'highlight.js/lib/languages/*'
