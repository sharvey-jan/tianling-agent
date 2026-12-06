import { describe, expect, it } from 'vitest'
import { extractPluginCandidates } from '../src/plugins/extract'

const manifest = (id = 'demo.plugin', patch: Record<string, unknown> = {}) => ({
  id,
  name: '演示插件',
  version: '1.0.0',
  description: '用于测试的最小插件',
  permissions: [] as string[],
  contributes: {
    composerActions: [{ id: 'hello', label: '打个招呼', action: { type: 'notify', message: '你好' } }],
  },
  ...patch,
})

const fence = (json: string, lang = 'json') => '```' + lang + '\n' + json + '\n```'

describe('extractPluginCandidates', () => {
  it('解析单个合法 json 块', () => {
    const text = `这是为你生成的插件：\n\n${fence(JSON.stringify(manifest()))}\n\n安装后即可使用。`
    const list = extractPluginCandidates(text)
    expect(list).toHaveLength(1)
    expect(list[0].manifest?.id).toBe('demo.plugin')
    expect(list[0].error).toBeUndefined()
    expect(list[0].raw).toContain('demo.plugin')
  })

  it('多个块中一个合法一个非法时分别给出 manifest / error', () => {
    const bad = { ...manifest('demo.bad'), permissions: undefined }
    const text = `${fence(JSON.stringify(manifest('demo.good')))}\n${fence(JSON.stringify(bad))}`
    const list = extractPluginCandidates(text)
    expect(list).toHaveLength(2)
    expect(list[0].manifest?.id).toBe('demo.good')
    expect(list[1].manifest).toBeUndefined()
    expect(list[1].error).toBeTruthy()
    expect(list[1].raw).toContain('demo.bad')
  })

  it('无 json 块时返回空数组', () => {
    expect(extractPluginCandidates('这里没有代码块，只是一段说明文字。')).toEqual([])
  })

  it('相同插件 id 只保留第一个', () => {
    const first = JSON.stringify(manifest('demo.same', { version: '1.0.0' }))
    const second = JSON.stringify(manifest('demo.same', { version: '2.0.0' }))
    const list = extractPluginCandidates(`${fence(first)}\n${fence(second)}`)
    expect(list).toHaveLength(1)
    expect(list[0].manifest?.version).toBe('1.0.0')
  })

  it('兼容大写 JSON 与大写围栏', () => {
    const text = fence(JSON.stringify(manifest('demo.upper')), 'JSON')
    const list = extractPluginCandidates(text)
    expect(list).toHaveLength(1)
    expect(list[0].manifest?.id).toBe('demo.upper')
  })

  it('忽略 js 等非 JSON 代码块', () => {
    const text = fence(JSON.stringify(manifest('demo.js')), 'js')
    expect(extractPluginCandidates(text)).toEqual([])
  })
})
