import { describe, expect, it } from 'vitest'
import { fmtTokens, usageTotal } from '../src/utils/format'

describe('fmtTokens', () => {
  it('空值与零返回空串', () => {
    expect(fmtTokens(undefined)).toBe('')
    expect(fmtTokens(null)).toBe('')
    expect(fmtTokens(0)).toBe('')
    expect(fmtTokens(-5)).toBe('')
  })

  it('小于 1000 显示原数', () => {
    expect(fmtTokens(1)).toBe('1')
    expect(fmtTokens(999)).toBe('999')
  })

  it('大于等于 1000 显示 k（一位小数，去尾零）', () => {
    expect(fmtTokens(1000)).toBe('1k')
    expect(fmtTokens(1234)).toBe('1.2k')
    expect(fmtTokens(12345)).toBe('12.3k')
    expect(fmtTokens(1500000)).toBe('1500k')
  })

  it('超大数值不出现小数点', () => {
    expect(fmtTokens(123456)).toBe('123k')
  })
})

describe('usageTotal', () => {
  it('输入与输出求和', () => {
    expect(usageTotal({ prompt_tokens: 120, completion_tokens: 45 })).toBe(165)
    expect(usageTotal({ prompt_tokens: 0, completion_tokens: 0 })).toBe(0)
  })

  it('缺字段或空值容错为 0', () => {
    expect(usageTotal(undefined)).toBe(0)
    expect(usageTotal(null)).toBe(0)
    expect(usageTotal({ prompt_tokens: undefined as unknown as number, completion_tokens: 7 })).toBe(7)
  })
})
