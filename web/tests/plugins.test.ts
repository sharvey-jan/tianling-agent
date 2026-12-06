import { describe, expect, it } from 'vitest'
import { manifestSummary, sanitizeHtml, validateManifest } from '../src/plugins/validate'
import { BRIDGE_METHOD_PERMISSION, callBridge } from '../src/plugins/bridge'
import { clampLayout } from '../src/plugins/layout'
import { renderTemplate } from '../src/plugins/template'
import { builtinPlugins } from '../src/stores/plugins'
import type { PluginManifest } from '../src/plugins/types'

const base = () => ({
  id: 'demo.plugin',
  name: '演示插件',
  version: '1.0.0',
  description: '用于测试的最小插件',
  permissions: [] as string[],
  contributes: {
    composerActions: [{ id: 'hello', label: '打个招呼', action: { type: 'notify', message: '你好' } }],
  },
})

const errorOf = (raw: unknown) => {
  const res = validateManifest(raw)
  return res.ok ? '' : res.error
}

describe('validateManifest', () => {
  it('合法的内置示例与最小插件通过', () => {
    const res = validateManifest(base())
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.manifest.id).toBe('demo.plugin')
    for (const m of builtinPlugins()) {
      expect(validateManifest(m).ok).toBe(true)
    }
  })

  it('接受 JSON 字符串，非法 JSON 给中文错误', () => {
    expect(validateManifest(JSON.stringify(base())).ok).toBe(true)
    expect(errorOf('not json{{{')).toContain('JSON')
    expect(errorOf('not json{{{')).toContain('插件清单')
  })

  it('缺少必填字段时拒绝', () => {
    for (const field of ['id', 'name', 'version', 'description', 'permissions'] as const) {
      const m: Record<string, unknown> = base()
      delete m[field]
      expect(validateManifest(m).ok).toBe(false)
    }
  })

  it('id 格式非法时拒绝', () => {
    expect(validateManifest({ ...base(), id: 'Bad Id' }).ok).toBe(false)
    expect(validateManifest({ ...base(), id: 'ab' }).ok).toBe(false)
    expect(validateManifest({ ...base(), id: '1abc' }).ok).toBe(false)
  })

  it('未知权限时拒绝', () => {
    expect(errorOf({ ...base(), permissions: ['shell'] })).toContain('权限')
  })

  it('空 contributes 时拒绝', () => {
    expect(validateManifest({ ...base(), contributes: {} }).ok).toBe(false)
    expect(validateManifest({ ...base(), contributes: { styles: {} } }).ok).toBe(false)
    expect(validateManifest({ ...base(), contributes: undefined }).ok).toBe(false)
  })

  it('html 型 ui 的 html 为空时拒绝', () => {
    const m = {
      ...base(),
      contributes: {
        navPages: [{ id: 'page', title: '页面', ui: { type: 'html', html: '   ' } }],
      },
    }
    expect(validateManifest(m).ok).toBe(false)
  })

  it('blocks 超过 200 个节点时拒绝', () => {
    const blocks = Array.from({ length: 201 }, (_, i) => ({ type: 'text', text: String(i) }))
    const m = { ...base(), contributes: { navPages: [{ id: 'p', title: '页面', ui: { type: 'blocks', blocks } }] } }
    expect(errorOf(m)).toContain('200')
  })

  it('html 超过 400KB 时拒绝', () => {
    const html = 'x'.repeat(400 * 1024 + 1)
    const m = { ...base(), contributes: { navPages: [{ id: 'p', title: '页面', ui: { type: 'html', html } }] } }
    expect(errorOf(m)).toContain('400KB')
  })

  it('insertText.text 超过 20000 字时拒绝', () => {
    const m = {
      ...base(),
      contributes: {
        composerActions: [{ id: 'a', label: '按钮', action: { type: 'insertText', text: 'x'.repeat(20001) } }],
      },
    }
    expect(validateManifest(m).ok).toBe(false)
  })

  it('未知 action / block 类型时拒绝', () => {
    const badAction = {
      ...base(),
      contributes: { composerActions: [{ id: 'a', label: '按钮', action: { type: 'shellExec', cmd: 'rm' } }] },
    }
    expect(validateManifest(badAction).ok).toBe(false)
    const badBlock = {
      ...base(),
      contributes: { navPages: [{ id: 'p', title: '页面', ui: { type: 'blocks', blocks: [{ type: 'video' }] } }] },
    }
    expect(validateManifest(badBlock).ok).toBe(false)
  })

  it('manifestSummary 统计贡献点', () => {
    const summary = manifestSummary(base() as unknown as PluginManifest)
    expect(summary).toBe('1 个按钮')
  })
})

describe('sanitizeHtml', () => {
  it('移除外链脚本、iframe / object / embed 与 javascript: 链接', () => {
    const input = [
      '<p>正文</p>',
      '<script src="https://evil.example/a.js"></script>',
      '<script>window.ok = 1</script>',
      '<iframe src="https://evil.example"></iframe>',
      '<object data="x.swf"></object>',
      '<embed src="x.swf">',
      '<a href="javascript:alert(1)">bad</a>',
      "<a href='javascript:void(0)'>bad2</a>",
      '<img src="javascript:alert(1)">',
    ].join('')
    const out = sanitizeHtml(input)
    expect(out).not.toContain('evil.example/a.js')
    expect(out).toContain('<script>window.ok = 1</script>')
    expect(out).not.toMatch(/<iframe/i)
    expect(out).not.toMatch(/<object/i)
    expect(out).not.toMatch(/<embed/i)
    expect(out).not.toMatch(/javascript:/i)
    expect(out).toContain('href="#"')
  })
})

describe('权限映射与桥接', () => {
  const methods = [
    'storage.get', 'storage.set', 'storage.remove',
    'skills.list', 'kb.search', 'kb.ingest',
    'mcp.list', 'mcp.set', 'chat.insert', 'chat.send',
    'notify', 'layout.set',
  ]

  it('覆盖所有支持方法', () => {
    expect(Object.keys(BRIDGE_METHOD_PERMISSION).sort()).toEqual([...methods].sort())
    expect(BRIDGE_METHOD_PERMISSION['storage.get']).toBe('storage')
    expect(BRIDGE_METHOD_PERMISSION['skills.list']).toBe('skills:read')
    expect(BRIDGE_METHOD_PERMISSION['kb.search']).toBe('kb:search')
    expect(BRIDGE_METHOD_PERMISSION['mcp.set']).toBe('mcp:write')
    expect(BRIDGE_METHOD_PERMISSION['chat.send']).toBe('chat:send')
    expect(BRIDGE_METHOD_PERMISSION['layout.set']).toBe('layout')
  })

  it('无权限时抛错', async () => {
    const manifest = validateManifest(base())
    expect(manifest.ok).toBe(true)
    if (!manifest.ok) return
    await expect(callBridge(manifest.manifest, 'storage.get', { key: 'k' })).rejects.toThrow('插件缺少权限 storage')
  })

  it('未知方法抛错', async () => {
    const manifest = validateManifest(base())
    if (!manifest.ok) throw new Error(manifest.error)
    await expect(callBridge(manifest.manifest, 'shell.exec', {})).rejects.toThrow('不支持的插件接口')
  })
})

describe('renderTemplate', () => {
  it('替换 {{input:key}} 占位', () => {
    expect(renderTemplate('便签：{{input:note}}', { note: '买咖啡' })).toBe('便签：买咖啡')
    expect(renderTemplate('{{input:a}}/{{input:b}}', { a: 'x', b: 'y' })).toBe('x/y')
    expect(renderTemplate('{{input:n}}{{input:n}}', { n: 'z' })).toBe('zz')
  })

  it('缺失 key 替换为空串，无占位原样返回', () => {
    expect(renderTemplate('值=[{{input:missing}}]', {})).toBe('值=[]')
    expect(renderTemplate('没有占位', { a: '1' })).toBe('没有占位')
  })
})

describe('clampLayout', () => {
  it('clamp 侧边栏与正文宽度', () => {
    expect(clampLayout({ sidebarWidth: 100, contentWidth: 500 })).toEqual({ sidebarWidth: 200, contentWidth: 760 })
    expect(clampLayout({ sidebarWidth: 500, contentWidth: 2000 })).toEqual({ sidebarWidth: 400, contentWidth: 1400 })
    expect(clampLayout({ sidebarWidth: 260, contentWidth: 900 })).toEqual({ sidebarWidth: 260, contentWidth: 900 })
  })

  it('校验 accent 并保留 collapse 状态', () => {
    expect(clampLayout({ accent: '#A1B2C3', sidebarCollapsed: false })).toEqual({
      accent: '#A1B2C3',
      sidebarCollapsed: false,
    })
    expect(clampLayout({ accent: 'red' })).toEqual({})
  })

  it('丢弃非有限数字', () => {
    expect(clampLayout({ sidebarWidth: NaN, contentWidth: Infinity })).toEqual({})
  })
})
