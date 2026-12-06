import { describe, expect, it } from 'vitest'
import { renderMessageTemplate } from '../src/plugins/template'

describe('renderMessageTemplate', () => {
  it('把 {{message}} 替换为消息内容', () => {
    expect(renderMessageTemplate('总结：{{message}}', '这是正文')).toBe('总结：这是正文')
    expect(renderMessageTemplate('{{message}}/{{message}}', 'x')).toBe('x/x')
  })

  it('未提供消息上下文时原样返回（向后兼容）', () => {
    expect(renderMessageTemplate('总结：{{message}}')).toBe('总结：{{message}}')
    expect(renderMessageTemplate('没有占位', 'x')).toBe('没有占位')
  })

  it('消息超过 20000 字时截断', () => {
    const long = 'a'.repeat(25000)
    const out = renderMessageTemplate('{{message}}', long)
    expect(out.length).toBe(20000)
    expect(out).toBe('a'.repeat(20000))
  })

  it('保留其它模板占位，不与 {{input:...}} 冲突', () => {
    expect(renderMessageTemplate('{{input:note}}|{{message}}', '正文')).toBe('{{input:note}}|正文')
  })
})
