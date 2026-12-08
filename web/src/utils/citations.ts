/**
 * 从检索片段中提取可读的位置标记：
 * PDF / PPT 的「【第 N 页】」优先，其次 Excel 的「【工作表名】」。
 * 没有位置标记时返回空串。
 */
export function locatorLabel(text: string): string {
  if (!text) return ''
  const page = text.match(/【\s*第\s*(\d+)\s*页\s*】/)
  if (page) return `第 ${page[1]} 页`
  const sheet = text.match(/【([^】\n]{1,16})】/)
  return sheet ? sheet[1] : ''
}
