import { describe, expect, it } from 'vitest'
import { highlightCodeBlocks, highlightSource, mapLang, type HLRoot } from '../src/utils/hl'

describe('mapLang 语言别名映射', () => {
  it('常用别名映射到已注册语言', () => {
    expect(mapLang('js')).toBe('javascript')
    expect(mapLang('jsx')).toBe('javascript')
    expect(mapLang('ts')).toBe('typescript')
    expect(mapLang('tsx')).toBe('typescript')
    expect(mapLang('sh')).toBe('bash')
    expect(mapLang('zsh')).toBe('bash')
    expect(mapLang('console')).toBe('shell')
    expect(mapLang('yml')).toBe('yaml')
    expect(mapLang('py')).toBe('python')
    expect(mapLang('golang')).toBe('go')
    expect(mapLang('rs')).toBe('rust')
    expect(mapLang('md')).toBe('markdown')
    expect(mapLang('html')).toBe('xml')
    expect(mapLang('htm')).toBe('xml')
    expect(mapLang('c++')).toBe('cpp')
    expect(mapLang('jsonc')).toBe('json')
    expect(mapLang('psql')).toBe('sql')
  })

  it('本身就是注册名时原样返回（大小写不敏感）', () => {
    expect(mapLang('go')).toBe('go')
    expect(mapLang('JSON')).toBe('json')
    expect(mapLang(' TypeScript ')).toBe('typescript')
    expect(mapLang('Bash')).toBe('bash')
    expect(mapLang('c')).toBe('c')
  })

  it('纯文本标注返回空（跳过高亮）', () => {
    for (const alias of ['txt', 'text', 'plain', 'plaintext', 'nohighlight', 'no-highlight', 'none']) {
      expect(mapLang(alias), alias).toBe('')
    }
    expect(mapLang('')).toBe('')
  })

  it('未注册语言返回空（走 highlightAuto）', () => {
    expect(mapLang('kotlin')).toBe('')
    expect(mapLang('ruby')).toBe('')
    expect(mapLang('powershell')).toBe('')
    expect(mapLang('swift')).toBe('')
  })
})

describe('highlightSource', () => {
  it('指定语言：JS 代码产出 hljs-token 类名（keyword/string）', async () => {
    const html = await highlightSource("const greeting = 'hello'", 'js')
    expect(html).toContain('hljs-keyword')
    expect(html).toContain('hljs-string')
    expect(html).toContain('greeting')
  })

  it('未注册语言走 highlightAuto（限定注册子集）', async () => {
    const html = await highlightSource('{"name": "天灵", "count": 3}', 'kotlin')
    expect(html).toContain('hljs-attr')
    expect(html).toContain('&quot;name&quot;') // hljs 输出会转义引号
  })

  it('无语言标注的代码同样自动识别', async () => {
    const html = await highlightSource('function greet(name) { return name }', '')
    expect(html).toContain('hljs-keyword')
  })

  it('纯文本相关度过低时不做高亮（返回 null）', async () => {
    const zh = '这是一段普通的中文说明文字，没有任何代码结构与关键字。'
    const en = 'Here is a short explanation sentence about the plan.'
    expect(await highlightSource(zh, '')).toBeNull()
    expect(await highlightSource(zh, 'txt')).toBeNull()
    expect(await highlightSource(en, '')).toBeNull()
  })
})

/* ---- highlightCodeBlocks：DOM 后处理与防重复标记 ----
   vitest 默认 node 环境无 jsdom，用满足 hl.ts 最小 DOM 接口的桩元素覆盖。 */
interface FakeEl {
  attrs: Record<string, string>
  textContent: string
  innerHTML: string
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  closest(): FakeEl | null
}

function fakeCode(text: string, langClass = ''): FakeEl {
  const attrs: Record<string, string> = {}
  if (langClass) attrs['class'] = langClass
  return {
    attrs,
    textContent: text,
    innerHTML: '',
    getAttribute(n) {
      return n in attrs ? attrs[n] : null
    },
    setAttribute(n, v) {
      attrs[n] = v
    },
    closest() {
      return null
    },
  }
}

function fakeRoot(els: FakeEl[]): HLRoot {
  return { querySelectorAll: () => els }
}

describe('highlightCodeBlocks DOM 后处理', () => {
  it('高亮目标语言、跳过纯文本并统一标记 data-hl', async () => {
    const js = fakeCode("const a = 'x'", 'language-js')
    const plain = fakeCode('plain text here', 'language-text')
    const changed = await highlightCodeBlocks(fakeRoot([js, plain]))
    expect(changed).toBe(1)
    expect(js.innerHTML).toContain('hljs-keyword')
    expect(plain.innerHTML).toBe('')
    expect(js.attrs['data-hl']).toBe('1')
    expect(plain.attrs['data-hl']).toBe('1')
  })

  it('已标记 data-hl 的元素跳过（防重复处理）', async () => {
    const el = fakeCode('const a = 1', 'language-js')
    el.setAttribute('data-hl', '1')
    el.innerHTML = 'SENTINEL'
    const changed = await highlightCodeBlocks(fakeRoot([el]))
    expect(changed).toBe(0)
    expect(el.innerHTML).toBe('SENTINEL')
  })

  it('流式重建的 DOM（新元素无标记）会被再次处理', async () => {
    const first = fakeCode('const a = 1', 'language-js')
    await highlightCodeBlocks(fakeRoot([first]))
    expect(first.innerHTML).toContain('hljs-keyword')
    // 内容变化 → v-html 重建 → 新的 code 元素不带 data-hl
    const second = fakeCode('const b = 2', 'language-js')
    const changed = await highlightCodeBlocks(fakeRoot([second]))
    expect(changed).toBe(1)
    expect(second.innerHTML).toContain('hljs-keyword')
  })

  it('无 language class 的元素保持原样但也被标记（不反复处理）', async () => {
    const el = fakeCode('没有语言标注的普通文字内容')
    const changed = await highlightCodeBlocks(fakeRoot([el]))
    expect(changed).toBe(0)
    expect(el.innerHTML).toBe('')
    expect(el.attrs['data-hl']).toBe('1')
  })
})
