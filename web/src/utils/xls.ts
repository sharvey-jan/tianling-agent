/**
 * 旧版 .xls 解析：WASM 内核只处理 OOXML（.xlsx），这里用 SheetJS 把 .xls
 * 转成按工作表分段的文本，再走 ingestText / 对话附件通道。
 * SheetJS 按需加载，不进入首屏包。
 */
export async function extractXlsText(data: ArrayBuffer): Promise<string> {
  const XLSX = await import('xlsx')
  const wb = XLSX.read(data, { type: 'array' })
  const parts: string[] = []
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name]
    if (!sheet) continue
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false })
    if (csv.trim()) parts.push(`【${name}】\n${csv.trim()}`)
  }
  if (!parts.length) throw new Error('表格中没有可读取的内容')
  return parts.join('\n\n')
}
