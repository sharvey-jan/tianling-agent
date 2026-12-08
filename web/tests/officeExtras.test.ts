import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { extractXlsText } from '../src/utils/xls'
import { locatorLabel } from '../src/utils/citations'

describe('旧版 Excel 解析', () => {
  it('把 .xls 工作簿转为按工作表分段的文本', async () => {
    const wb = XLSX.utils.book_new()
    const ws = XLSX.utils.aoa_to_sheet([
      ['产品', '数量'],
      ['苹果', 42],
    ])
    XLSX.utils.book_append_sheet(wb, ws, '销售')
    const buf = XLSX.write(wb, { type: 'array', bookType: 'biff8' }) as ArrayBuffer

    const text = await extractXlsText(buf)
    expect(text).toContain('【销售】')
    expect(text).toContain('产品,数量')
    expect(text).toContain('苹果,42')
  })

  it('空工作簿给出可读错误', async () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), '空表')
    const buf = XLSX.write(wb, { type: 'array', bookType: 'biff8' }) as ArrayBuffer
    await expect(extractXlsText(buf)).rejects.toThrow('没有可读取')
  })
})

describe('来源位置标记', () => {
  it('优先识别页码', () => {
    expect(locatorLabel('【第 3 页】\n会议内容')).toBe('第 3 页')
  })

  it('识别 Excel 工作表名', () => {
    expect(locatorLabel('【销售数据】\n产品,数量')).toBe('销售数据')
  })

  it('普通文本不产生标记', () => {
    expect(locatorLabel('这是一段普通正文')).toBe('')
  })
})
