/**
 * PDF 文本抽取：基于 pdf.js 在浏览器端逐页提取文本，
 * 抽取结果走 ingestText 通道进入 Go 内核的本地索引（文件不上传）。
 */
import * as pdfjsLib from 'pdfjs-dist'
// Vite 以 ?url 引入 worker 资源
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

export async function extractPdfText(
  file: File,
  onProgress?: (page: number, total: number) => void,
): Promise<string> {
  const buf = await file.arrayBuffer()
  const task = pdfjsLib.getDocument({ data: buf })
  const doc = await task.promise
  const parts: string[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const tc = await page.getTextContent()
    let lastY: number | undefined
    let line = ''
    const lines: string[] = []
    for (const item of tc.items) {
      if (!('str' in item)) continue
      // 依据 y 坐标变化还原换行
      if (lastY !== undefined && Math.abs(item.transform[5] - lastY) > 2) {
        lines.push(line.trim())
        line = ''
      }
      line += item.str
      lastY = item.transform[5]
    }
    if (line.trim()) lines.push(line.trim())
    // 保留页码标记：检索片段可显示「第 N 页」，回答引用更可定位
    const pageText = lines.filter(Boolean).join('\n').trim()
    if (pageText) parts.push(`【第 ${i} 页】\n${pageText}`)
    onProgress?.(i, doc.numPages)
  }
  await task.destroy()
  return parts.join('\n\n')
}
