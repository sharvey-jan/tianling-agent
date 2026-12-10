import { describe, expect, it } from 'vitest'
import { extractRtfText } from '../src/utils/rtf'

/**
 * 构造 RTF 字节：模板按 raw 处理（保留单反斜杠），插值原样拼入。
 * 非 ASCII 文本须写成 \'hh 转义（GBK 编码），与真实 RTF 一致。
 */
function rtf(parts: TemplateStringsArray, ...subs: string[]): ArrayBuffer {
  let raw = ''
  for (let i = 0; i < parts.raw.length; i++) {
    raw += parts.raw[i] + (i < subs.length ? subs[i] : '')
  }
  return new TextEncoder().encode(raw).buffer as ArrayBuffer
}

/** 把 GBK 十六进制串转成 RTF \'hh 转义序列。 */
const esc = (hex: string) => (hex.match(/../g) ?? []).map((h) => `\\'${h}`).join('')

// 常用汉字的 GBK 编码（避免测试里手抄转义）
const e = {
  第一段: esc('b5dad2bbb6ce'),
  第二段: esc('b5dab6feb6ce'),
  报告: esc('b1a8b8e6'),
  正文开始: esc('d5fdcec4bfaacabc'),
  写测: esc('d0b4b2e2'),
}

describe('RTF 文本提取', () => {
  it('普通文本与段落：剥离控制词、\\par 转换行', () => {
    const buf = rtf`{\rtf1\ansi{\fonttbl{\f0 SimSun;}}\f0\fs24 ${e.第一段}\par ${e.第二段}}`
    const text = extractRtfText(buf)
    expect(text).toContain('第一段')
    expect(text).toContain('第二段')
    expect(text).not.toContain('fonttbl')
    expect(text).not.toContain('fs24')
  })

  it('\\uN Unicode 转义还原中文并跳过回退字符', () => {
    // 「你好」= U+4F60(20320) U+597D(22909)，Word 输出常带回退字符 '?'
    const buf = rtf`{\rtf1\uc1\u20320 ?\u22909 ?}`
    expect(extractRtfText(buf)).toBe('你好')
  })

  it("\\'hh GBK 双字节按 GBK 解码，控制词不串扰", () => {
    // 「写测」GBK = D0B4 B2E2
    const buf = rtf`{\rtf1\ansi\ansicpg936${e.写测}\par done}`
    const text = extractRtfText(buf)
    expect(text).toContain('写测')
    expect(text).toContain('done')
  })

  it('字体表/颜色表整组丢弃，不混入正文', () => {
    const buf = rtf`{\rtf1{\colortbl;\red0\green0\blue255;}{\info{\title ${e.报告}}}${e.正文开始}}`
    const text = extractRtfText(buf)
    expect(text).toContain('正文开始')
    expect(text).not.toContain('colortbl')
    expect(text).not.toContain('报告')
  })

  it('非 RTF 内容抛出可读错误', () => {
    const buf = new TextEncoder().encode('plain text, not rtf').buffer as ArrayBuffer
    expect(() => extractRtfText(buf)).toThrow('不是有效的 RTF 文档')
  })
})
