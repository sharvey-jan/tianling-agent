import { describe, expect, it } from 'vitest'
import { parseSkillPackJSON, SKILL_TEMPLATES } from '../src/stores/skillpacks'

describe('parseSkillPackJSON', () => {
  it('合法技能包返回规范化字段（去首尾空白）', () => {
    const raw = JSON.stringify({ name: ' 周报生成器 ', description: ' 整理周报 ', prompt: ' 输出四节 ', extra: 1 })
    expect(parseSkillPackJSON(raw)).toEqual({ name: '周报生成器', description: '整理周报', prompt: '输出四节' })
  })

  it('非 JSON 文本报错', () => {
    expect(() => parseSkillPackJSON('not json{{')).toThrow('不是合法的 JSON 文本')
  })

  it('数组与非对象报错', () => {
    expect(() => parseSkillPackJSON('[1,2]')).toThrow('JSON 对象')
    expect(() => parseSkillPackJSON('"str"')).toThrow('JSON 对象')
    expect(() => parseSkillPackJSON('null')).toThrow('JSON 对象')
  })

  it('缺少必填字段报错', () => {
    expect(() => parseSkillPackJSON('{"description":"d","prompt":"p"}')).toThrow('name')
    expect(() => parseSkillPackJSON('{"name":"n","prompt":"p"}')).toThrow('description')
    expect(() => parseSkillPackJSON('{"name":"n","description":"d"}')).toThrow('prompt')
  })

  it('字段为空串或非字符串视为缺失', () => {
    expect(() => parseSkillPackJSON('{"name":"  ","description":"d","prompt":"p"}')).toThrow('name')
    expect(() => parseSkillPackJSON('{"name":123,"description":"d","prompt":"p"}')).toThrow('name')
  })
})

describe('SKILL_TEMPLATES', () => {
  it('至少提供 12 个内置模板', () => {
    expect(SKILL_TEMPLATES.length).toBeGreaterThanOrEqual(12)
  })

  it('每个模板字段完整且 id 唯一', () => {
    const ids = new Set<string>()
    for (const t of SKILL_TEMPLATES) {
      expect(t.id.trim()).not.toBe('')
      expect(t.name.trim()).not.toBe('')
      expect(t.description.trim()).not.toBe('')
      expect(t.prompt.trim()).not.toBe('')
      expect(ids.has(t.id)).toBe(false)
      ids.add(t.id)
    }
  })
})
