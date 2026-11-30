/** 回复内容的复制 / 下载 / 打印导出工具。 */

export function sanitizeFilename(name: string): string {
  const base = (name || '天灵回复').replace(/[\\/:*?"<>|]/g, '_').trim()
  return (base || '天灵回复').slice(0, 60)
}

/** 复制文本，优先使用 Clipboard API，失败时回退 execCommand。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 继续尝试回退方案
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 下载 Markdown 原文。 */
export function downloadMarkdown(title: string, content: string) {
  downloadBlob(`${sanitizeFilename(title)}.md`, new Blob([content], { type: 'text/markdown;charset=utf-8' }))
}

const DOC_STYLE = `
  body { font-family: 'Microsoft YaHei', 'PingFang SC', sans-serif; font-size: 12pt; line-height: 1.75; color: #1f1b15; }
  h1, h2, h3 { line-height: 1.35; margin: 16px 0 8px; }
  p { margin: 8px 0; }
  ul, ol { padding-left: 22px; margin: 8px 0; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0; }
  th, td { border: 1px solid #c9bfa8; padding: 6px 10px; font-size: 10.5pt; }
  code { background: #f1ece1; padding: 1px 5px; border-radius: 4px; font-family: Consolas, monospace; }
  pre { background: #f1ece1; padding: 10px 12px; border-radius: 6px; overflow-x: auto; }
  blockquote { border-left: 3px solid #c0351f; margin: 8px 0; padding: 2px 12px; color: #6b6355; }
`

function documentHTML(title: string, html: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHTML(title)}</title>
<style>${DOC_STYLE} @page { size: A4; margin: 18mm; }</style></head>
<body>${html}</body></html>`
}

function escapeHTML(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
}

/** 下载为 Word（.doc，HTML 文档格式，Word / WPS 可直接打开）。 */
export function downloadWord(title: string, renderedHtml: string) {
  const html = documentHTML(title, renderedHtml)
  downloadBlob(
    `${sanitizeFilename(title)}.doc`,
    new Blob(['\ufeff', html], { type: 'application/msword' }),
  )
}

/** 通过浏览器打印生成 PDF；返回是否成功打开打印窗口。 */
export function printPdf(title: string, renderedHtml: string): boolean {
  const win = window.open('', '_blank', 'width=900,height=720')
  if (!win) return false
  win.document.open()
  win.document.write(
    documentHTML(title, renderedHtml).replace(
      '</body>',
      '<script>window.addEventListener("load", function () { setTimeout(function () { window.print() }, 200) })</script></body>',
    ),
  )
  win.document.close()
  return true
}
