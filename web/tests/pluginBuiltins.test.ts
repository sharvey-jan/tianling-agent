import { describe, expect, it } from 'vitest'
import { builtinPlugins } from '../src/stores/plugins'
import { validateManifest } from '../src/plugins/validate'

describe('内置示例插件', () => {
  const list = builtinPlugins()

  it('全部通过 manifest 校验', () => {
    expect(list.length).toBeGreaterThanOrEqual(7)
    for (const m of list) {
      const r = validateManifest(m)
      expect(r.ok, `${m.id} 校验失败：${r.ok ? '' : r.error}`).toBe(true)
    }
  })

  it('id 唯一且以 builtin. 开头', () => {
    const ids = list.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id.startsWith('builtin.')).toBe(true)
  })

  it('覆盖四类扩展点', () => {
    const all = list.flatMap((m) => [
      ...(m.contributes.navPages ? ['nav'] : []),
      ...(m.contributes.floating ? ['floating'] : []),
      ...(m.contributes.composerActions ? ['composer'] : []),
      ...(m.contributes.messageActions ? ['message'] : []),
    ])
    expect(all).toContain('nav')
    expect(all).toContain('floating')
    expect(all).toContain('composer')
    expect(all).toContain('message')
  })
})
