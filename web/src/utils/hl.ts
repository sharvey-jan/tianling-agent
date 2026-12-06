/**
 * 代码块语法高亮（DOM 后处理）。
 *
 * renderMarkdown 是同步渲染且被模板同步调用，因此高亮作为渲染后的增强步骤：
 * ChatPanel 在消息 DOM 更新后调用 highlightCodeBlocks(container)，对
 * .code-block 内的 code 元素做 highlight.js 高亮（替换 innerHTML）。
 *
 * highlight.js 走动态 import（核心 + 逐个语言显式引入），不进首屏 bundle；
 * 语言模块只注册常用子集，未注册语言用 highlightAuto 在该子集内猜测。
 */
import type { HLJSApi, LanguageFn } from 'highlight.js'

/** 按需注册的语言（显式 loader，避免 glob 动态引入把全部语言打进 chunk） */
const LANG_LOADERS: Record<string, () => Promise<{ default: LanguageFn }>> = {
  javascript: () => import('highlight.js/lib/languages/javascript'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  json: () => import('highlight.js/lib/languages/json'),
  bash: () => import('highlight.js/lib/languages/bash'),
  shell: () => import('highlight.js/lib/languages/shell'),
  python: () => import('highlight.js/lib/languages/python'),
  go: () => import('highlight.js/lib/languages/go'),
  java: () => import('highlight.js/lib/languages/java'),
  sql: () => import('highlight.js/lib/languages/sql'),
  css: () => import('highlight.js/lib/languages/css'),
  xml: () => import('highlight.js/lib/languages/xml'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
  rust: () => import('highlight.js/lib/languages/rust'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  php: () => import('highlight.js/lib/languages/php'),
}

/** 常见别名 → 已注册语言名（大小写不敏感，mapLang 里统一转小写） */
const LANG_ALIAS: Record<string, string> = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript',
  py: 'python', python3: 'python', py3: 'python',
  sh: 'bash', zsh: 'bash', console: 'shell', terminal: 'shell',
  yml: 'yaml',
  golang: 'go', rs: 'rust',
  md: 'markdown', mkd: 'markdown',
  html: 'xml', htm: 'xml', xhtml: 'xml', svg: 'xml', vue: 'xml',
  'c++': 'cpp', cc: 'cpp', cxx: 'cpp', h: 'cpp', hpp: 'cpp',
  jsonc: 'json', json5: 'json',
  psql: 'sql', mysql: 'sql', sqlite: 'sql', plsql: 'sql',
  scss: 'css', less: 'css',
}

/** 明确按纯文本展示、不做高亮的语言标注 */
const PLAIN_LANGS = new Set(['text', 'txt', 'plain', 'plaintext', 'nohighlight', 'no-highlight', 'none'])

/** highlightAuto 结果低于该相关度视为「不是代码」，保持原样（实测：无标注真实代码 ≥3，普通语句 ≤1） */
const AUTO_MIN_RELEVANCE = 3

/** 把代码块语言标注映射为已注册的 hljs 语言名；未注册/纯文本返回 '' */
export function mapLang(alias: string): string {
  const raw = (alias || '').trim().toLowerCase()
  if (!raw || PLAIN_LANGS.has(raw)) return ''
  const name = LANG_ALIAS[raw] ?? raw
  return LANG_LOADERS[name] ? name : ''
}

let hljsPromise: Promise<HLJSApi> | null = null

/** 动态加载 hljs 核心 + 注册全部常用语言（只加载一次，结果缓存） */
function loadHljs(): Promise<HLJSApi> {
  hljsPromise ??= (async () => {
    const hljs: HLJSApi = (await import('highlight.js/lib/core')).default
    await Promise.all(
      Object.entries(LANG_LOADERS).map(async ([name, load]) => {
        hljs.registerLanguage(name, (await load()).default)
      }),
    )
    return hljs
  })()
  return hljsPromise
}

/**
 * 高亮一段代码文本，返回带 hljs-* class 的安全 HTML（hljs 会转义内容）。
 * 未知语言走 highlightAuto（限定已注册子集），相关度过低视为纯文本返回 null。
 */
export async function highlightSource(code: string, lang: string): Promise<string | null> {
  const name = mapLang(lang)
  const hljs = await loadHljs()
  try {
    if (name) return hljs.highlight(code, { language: name, ignoreIllegals: true }).value
    const result = hljs.highlightAuto(code, Object.keys(LANG_LOADERS))
    return result.relevance >= AUTO_MIN_RELEVANCE ? result.value : null
  } catch {
    return null
  }
}

/** 最小化 DOM 依赖：真实元素与测试桩都可满足 */
interface HLElement {
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  readonly textContent: string | null
  innerHTML: string
  closest?(selectors: string): HLElement | null
}

export interface HLRoot {
  querySelectorAll(selectors: string): HLElement[]
}

/** 语言识别：优先 code 元素上的 language-* class，其次外层 .code-block 的 data-lang */
function langOf(el: HLElement): string {
  const m = /(?:^|\s)language-([\w#+.-]+)/.exec(el.getAttribute('class') || '')
  if (m) return m[1].toLowerCase()
  const block = el.closest?.('.code-block')
  return (block?.getAttribute('data-lang') || '').trim().toLowerCase()
}

/**
 * 对容器内所有 .code-block pre code 做高亮（已标记 data-hl 的跳过）。
 * 返回本次实际改写的元素数。流式渲染会重建 DOM、标记随之失效，天然支持重复调用。
 */
export async function highlightCodeBlocks(root: HLRoot): Promise<number> {
  let changed = 0
  for (const el of Array.from(root.querySelectorAll('.code-block pre code'))) {
    if (el.getAttribute('data-hl')) continue
    // 先标记再处理：同一元素只处理一次，也避免并发调用重复高亮
    el.setAttribute('data-hl', '1')
    const lang = langOf(el)
    if (PLAIN_LANGS.has(lang)) continue
    const html = await highlightSource(el.textContent ?? '', lang)
    if (html) {
      el.innerHTML = html
      changed++
    }
  }
  return changed
}
