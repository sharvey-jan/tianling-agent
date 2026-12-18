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

  it('network 需先申请 net 权限，域名归一化并去重', () => {
    expect(errorOf({ ...base(), network: { allowedHosts: ['api.example.com'] } })).toContain('net 权限')
    const ok = validateManifest({
      ...base(),
      permissions: ['net'],
      network: { allowedHosts: ['API.Example.com', 'api.example.com', '*.cdn.example.com', '127.0.0.1:8080'] },
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.manifest.network?.allowedHosts).toEqual(['api.example.com', '*.cdn.example.com', '127.0.0.1:8080'])
    expect(errorOf({ ...base(), permissions: ['net'], network: { allowedHosts: ['not a host'] } })).toContain('不是合法域名')
    expect(errorOf({ ...base(), permissions: ['net'], network: { allowedHosts: 'x' } })).toContain('必须是数组')
  })

  it('tasks 需先申请 tasks 权限，任务与步骤逐项校验', () => {
    const task = {
      id: 'daily',
      name: '每日提醒',
      schedule: { cron: '30 9 * * *' },
      steps: [{ id: 'r', type: 'http', url: 'https://example.com/a', method: 'post' }],
    }
    expect(errorOf({ ...base(), tasks: [task] })).toContain('tasks 权限')
    const ok = validateManifest({ ...base(), permissions: ['tasks'], tasks: [task] })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.manifest.tasks?.[0].steps[0].method).toBe('POST')
      expect(manifestSummary(ok.manifest)).toContain('1 个后台任务')
    }
    expect(errorOf({ ...base(), permissions: ['tasks'], tasks: [{ ...task, schedule: { cron: '99 * * * *' } }] })).toContain('cron')
    expect(errorOf({ ...base(), permissions: ['tasks'], tasks: [{ ...task, steps: [] }] })).toContain('steps')
    expect(errorOf({ ...base(), permissions: ['tasks'], tasks: [task, { ...task }] })).toContain('重复')
    expect(errorOf({ ...base(), permissions: ['tasks'], tasks: [{ ...task, steps: [{ type: 'shell', cmd: 'x' }] }] })).toContain('不支持的步骤类型')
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
    'fs.read', 'fs.write', 'fs.list', 'fs.remove',
    'net.fetch',
    'tasks.list', 'tasks.create', 'tasks.update', 'tasks.remove', 'tasks.run', 'tasks.logs',
  ]

  it('覆盖所有支持方法', () => {
    expect(Object.keys(BRIDGE_METHOD_PERMISSION).sort()).toEqual([...methods].sort())
    expect(BRIDGE_METHOD_PERMISSION['storage.get']).toBe('storage')
    expect(BRIDGE_METHOD_PERMISSION['skills.list']).toBe('skills:read')
    expect(BRIDGE_METHOD_PERMISSION['kb.search']).toBe('kb:search')
    expect(BRIDGE_METHOD_PERMISSION['mcp.set']).toBe('mcp:write')
    expect(BRIDGE_METHOD_PERMISSION['chat.send']).toBe('chat:send')
    expect(BRIDGE_METHOD_PERMISSION['layout.set']).toBe('layout')
    expect(BRIDGE_METHOD_PERMISSION['fs.read']).toBe('fs:read')
    expect(BRIDGE_METHOD_PERMISSION['fs.write']).toBe('fs:write')
    expect(BRIDGE_METHOD_PERMISSION['fs.list']).toBe('fs:read')
    expect(BRIDGE_METHOD_PERMISSION['fs.remove']).toBe('fs:write')
    expect(BRIDGE_METHOD_PERMISSION['net.fetch']).toBe('net')
    expect(BRIDGE_METHOD_PERMISSION['tasks.run']).toBe('tasks')
  })

  it('新增能力缺权限时抛错', async () => {
    const manifest = validateManifest(base())
    if (!manifest.ok) throw new Error(manifest.error)
    const m = manifest.manifest
    await expect(callBridge(m, 'fs.read', { path: 'a.txt' })).rejects.toThrow('插件缺少权限 fs:read')
    await expect(callBridge(m, 'fs.write', { path: 'a.txt', content: 'x' })).rejects.toThrow('插件缺少权限 fs:write')
    await expect(callBridge(m, 'net.fetch', { url: 'https://example.com' })).rejects.toThrow('插件缺少权限 net')
    await expect(callBridge(m, 'tasks.list', {})).rejects.toThrow('插件缺少权限 tasks')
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
