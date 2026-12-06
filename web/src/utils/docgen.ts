/** 真 Office 文件导出：Markdown → .docx（docx 库）/ .xlsx（SheetJS）。 */
import { parseBlocks, type Block } from './mdBlocks'
import { downloadBlob, sanitizeFilename } from './export'

/** 下载为真正的 .docx（Word / WPS 原生格式）。 */
export async function downloadDocx(title: string, markdown: string): Promise<void> {
  const blocks = parseBlocks(markdown)
  const docx = await import('docx')
  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
    HeadingLevel,
    Table,
    TableRow,
    TableCell,
    WidthType,
    AlignmentType,
  } = docx

  const children: (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] = []
  const headingLevels = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ]
  const headingOf = (level: number) => headingLevels[Math.min(5, Math.max(0, level - 1))]

  const pushText = (text: string, opts: { bold?: boolean; italics?: boolean; mono?: boolean; indent?: boolean } = {}) => {
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text,
            bold: opts.bold,
            italics: opts.italics,
            font: opts.mono ? 'Consolas' : undefined,
          }),
        ],
        indent: opts.indent ? { left: 360 } : undefined,
        spacing: { after: 120 },
      }),
    )
  }

  for (const b of blocks as Block[]) {
    switch (b.type) {
      case 'heading':
        children.push(
          new Paragraph({
            heading: headingOf(b.level),
            children: [new TextRun({ text: b.text, bold: true })],
            spacing: { before: 200, after: 100 },
          }),
        )
        break
      case 'paragraph':
        pushText(b.text)
        break
      case 'list':
        b.items.forEach((item, i) => {
          children.push(
            new Paragraph({
              children: [new TextRun({ text: b.ordered ? `${i + 1}. ${item}` : `• ${item}` })],
              indent: { left: 360 },
              spacing: { after: 60 },
            }),
          )
        })
        break
      case 'code':
        children.push(
          new Paragraph({
            children: [new TextRun({ text: b.text, font: 'Consolas', size: 20 })],
            shading: { fill: 'F2F2F3' },
            spacing: { before: 80, after: 120 },
          }),
        )
        break
      case 'quote':
        children.push(
          new Paragraph({
            children: [new TextRun({ text: b.text, italics: true, color: '666666' })],
            indent: { left: 360 },
            spacing: { after: 120 },
          }),
        )
        break
      case 'hr':
        children.push(new Paragraph({ children: [new TextRun({ text: '—'.repeat(20), color: 'BBBBBB' })], alignment: AlignmentType.CENTER }))
        break
      case 'table': {
        const rows = [b.header, ...b.rows].map(
          (cells, ri) =>
            new TableRow({
              children: cells.map(
                (cell) =>
                  new TableCell({
                    children: [new Paragraph({ children: [new TextRun({ text: cell, bold: ri === 0 })] })],
                  }),
              ),
            }),
        )
        children.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }))
        children.push(new Paragraph({ text: '' }))
        break
      }
    }
  }

  const doc = new Document({
    sections: [
      {
        properties: {},
        children: children.length ? children : [new Paragraph({ text: '（空文档）' })],
      },
    ],
  })
  const blob = await Packer.toBlob(doc)
  downloadBlob(`${sanitizeFilename(title)}.docx`, blob)
}

/** 下载为 .xlsx：优先把文档中的表格转成多张工作表，无表格时输出正文行。 */
export async function downloadXlsx(title: string, markdown: string): Promise<void> {
  const blocks = parseBlocks(markdown)
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  const tables = blocks.filter((b): b is Extract<Block, { type: 'table' }> => b.type === 'table')

  if (tables.length) {
    tables.forEach((t, i) => {
      const aoa = [t.header, ...t.rows]
      const ws = XLSX.utils.aoa_to_sheet(aoa)
      const name = `表格${i + 1}`.slice(0, 31)
      XLSX.utils.book_append_sheet(wb, ws, name)
    })
  } else {
    const rows: string[][] = []
    let lastHeading = ''
    for (const b of blocks) {
      if (b.type === 'heading') {
        lastHeading = b.text
        rows.push([b.text])
      } else if (b.type === 'paragraph' || b.type === 'quote') {
        rows.push([lastHeading, b.text])
      } else if (b.type === 'list') {
        b.items.forEach((it) => rows.push([lastHeading, it]))
      }
    }
    const ws = XLSX.utils.aoa_to_sheet(rows.length ? rows : [['（空内容）']])
    XLSX.utils.book_append_sheet(wb, ws, '正文')
  }

  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
  downloadBlob(
    `${sanitizeFilename(title)}.xlsx`,
    new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
  )
}
