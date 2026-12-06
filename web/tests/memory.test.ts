import { describe, expect, it } from 'vitest'
import { parseMemoryExtract } from '../src/stores/memory'

describe('parseMemoryExtract', () => {
  it('解析纯 JSON 数组', () => {
    expect(parseMemoryExtract('["用户偏好简洁回复","正在开发 Go WASM 项目"]')).toEqual([
      '用户偏好简洁回复',
      '正在开发 Go WASM 项目',
    ])
  })

  it('容忍代码围栏与前后缀文本', () => {
    expect(parseMemoryExtract('提取结果：\n```json\n["偏好深色主题"]\n```\n以上。')).toEqual(['偏好深色主题'])
    expect(parseMemoryExtract('如下 ["a","b"] 完毕')).toEqual(['a', 'b'])
  })

  it('没有记忆时输出空数组', () => {
    expect(parseMemoryExtract('[]')).toEqual([])
    expect(parseMemoryExtract('```json\n[]\n```')).toEqual([])
    expect(parseMemoryExtract('没有任何值得记住的内容')).toEqual([])
  })

  it('非法输出返回空数组', () => {
    expect(parseMemoryExtract('')).toEqual([])
    expect(parseMemoryExtract('not json [')).toEqual([])
    expect(parseMemoryExtract('{"a":1}')).toEqual([])
    expect(parseMemoryExtract('[1, 2, "有效项"]')).toEqual(['有效项'])
    expect(parseMemoryExtract('["a",')).toEqual([])
  })

  it('过滤空白项并去首尾空白', () => {
    expect(parseMemoryExtract('["  a  ", "", "   "]')).toEqual(['a'])
  })
})
