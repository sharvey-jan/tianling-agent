/** 智能体回复导出为真 PowerPoint：Markdown → .pptx（pptxgenjs）。 */
import { parseBlocks, plain, type Block } from './mdBlocks'
import { sanitizeFilename } from './export'

export type SlideSpec = {
  title: string
  bullets?: string[]
  table?: { head: string[]; rows: string[][] }
  code?: string
  notes?: string
}

/** 单页最多 bullet 数，超出自动续页。 */
const MAX_BULLETS = 8
/** 表格最多列数，超出截断。 */
const MAX_TABLE_COLS = 6
/** 代码块最多行数，超出截断。 */
const MAX_CODE_LINES = 20
/** 超过该长度的段落按句号/分号切分。 */
const PARA_SPLIT_THRESHOLD = 120

/** 去掉行内标记后再剥掉列表符号，得到单条正文。 */
function cleanListItem(line: string): string {
  return plain(line)
    .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    .trim()
}

/** 把一条列表项（可能内含嵌套列表）展开为带「— 」缩进的 bullets。 */
function listItemBullets(item: string): string[] {
  const lines = item.split(/\r?\n/)
  const first = cleanListItem(lines[0] || '')
  const out: string[] = first ? [first] : []
  // 同一列表项内的嵌套缩进层级：按出现过的缩进值排序计算深度
  const levels: number[] = []

  for (const line of lines.slice(1)) {
    const indent = (line.match(/^\s*/)?.[0] || '').length
    const isNested = /^\s*(?:[-*+]|\d+[.)])\s+/.test(line)
    if (!isNested) {
      // 普通换行属于上一条的续写，合并进上一条
      const text = plain(line)
      if (!text) continue
      if (out.length) out[out.length - 1] += ' ' + text
      else out.push(text)
      continue
    }
    const text = cleanListItem(line)
    if (!text) continue
    if (!levels.includes(indent)) {
      levels.push(indent)
      levels.sort((a, b) => a - b)
    }
    const depth = levels.indexOf(indent) + 1
    out.push('— '.repeat(depth) + text)
  }
  return out
}

/** 长段落按句号/分号切分为多条；单条超长仍保留为一条。 */
function splitParagraph(text: string): string[] {
  const t = text.trim()
  if (!t) return []
  if (t.length <= PARA_SPLIT_THRESHOLD) return [t]
  const parts = (t.match(/[^。；]+[。；]?/g) || []).map((s) => s.trim()).filter(Boolean)
  return parts.length ? parts : [t]
}

/**
 * 把 Markdown 回复拆成分页幻灯片：
 * - 封面：第一个 h1 或传入 title
 * - h1/h2 开新页，h3+ 作为「· 」bullet
 * - 段落/列表/引用转 bullets，表格、代码各自单独成页
 * - 单页 bullets 超过 8 条自动续页（标题加「（续）」）
 */
export function buildSlides(markdown: string, title?: string): SlideSpec[] {
  const blocks = parseBlocks(markdown)
  const firstH1 = blocks.find(
    (b): b is Extract<Block, { type: 'heading' }> => b.type === 'heading' && b.level === 1,
  )
  const docTitle = (title || '').trim() || firstH1?.text || '天灵回复'
  const slides: SlideSpec[] = [{ title: docTitle }]

  let sectionTitle = docTitle
  let current: SlideSpec | null = null

  const createContentSlide = (heading: string, continuation = false): SlideSpec => {
    const base = heading.replace(/（续）$/, '') || docTitle
    const spec: SlideSpec = { title: continuation ? `${base}（续）` : base, bullets: [] }
    slides.push(spec)
    return spec
  }

  const ensureSlide = (): SlideSpec => {
    if (!current) current = createContentSlide(sectionTitle)
    return current
  }

  const addBullet = (text: string) => {
    if (!text) return
    let slide = ensureSlide()
    if ((slide.bullets?.length ?? 0) >= MAX_BULLETS) {
      slide = createContentSlide(sectionTitle, true)
      current = slide
    }
    slide.bullets!.push(text)
  }

  blocks.forEach((b, index) => {
    switch (b.type) {
      case 'heading': {
        if (!b.text) break
        // 封面已使用文档首个 h1，避免重复出页
        if (index === 0 && b.level === 1 && b.text === docTitle) break
        if (b.level <= 2) {
          sectionTitle = b.text
          current = null
        } else {
          addBullet('· ' + b.text)
        }
        break
      }
      case 'paragraph': {
        for (const sentence of splitParagraph(b.text)) addBullet(sentence)
        break
      }
      case 'list': {
        for (const item of b.items) {
          for (const line of listItemBullets(item)) addBullet(line)
        }
        break
      }
      case 'quote': {
        addBullet('引：' + b.text)
        break
      }
      case 'table': {
        if (!b.header.length) break
        const truncated = b.header.length > MAX_TABLE_COLS
        const spec: SlideSpec = {
          title: `${sectionTitle} · 表格${truncated ? `（仅显示前 ${MAX_TABLE_COLS} 列）` : ''}`,
          table: {
            head: b.header.slice(0, MAX_TABLE_COLS),
            rows: b.rows.map((r) => r.slice(0, MAX_TABLE_COLS)),
          },
        }
        if (truncated) spec.notes = `原表格共 ${b.header.length} 列，已截断为前 ${MAX_TABLE_COLS} 列。`
        slides.push(spec)
        current = null
        break
      }
      case 'code': {
        const allLines = b.text.replace(/\r?\n$/, '').split(/\r?\n/)
        if (!allLines.join('').trim()) break
        const truncated = allLines.length > MAX_CODE_LINES
        const kept = truncated ? allLines.slice(0, MAX_CODE_LINES) : allLines
        const code = truncated
          ? `${kept.join('\n')}\n…（共 ${allLines.length} 行）`
          : kept.join('\n')
        const spec: SlideSpec = { title: `${sectionTitle} · 代码`, code }
        if (truncated) spec.notes = `代码共 ${allLines.length} 行，已截断为前 ${MAX_CODE_LINES} 行。`
        slides.push(spec)
        current = null
        break
      }
      default:
        break
    }
  })

  return slides
}

const PRIMARY = 'C0351F'
const INK = '1F1B15'
const MUTED = '6B6355'
const PAPER = 'F7F3EC'
const BODY = '33302B'
const FONT = 'Microsoft YaHei'
const MONO = 'Consolas'

/** 生成并下载真正的 .pptx（16:9，朱砂主题）。 */
export async function downloadPptx(title: string, markdown: string): Promise<void> {
  const specs = buildSlides(markdown, title)
  const { default: PptxGenJS } = await import('pptxgenjs')
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_16x9'
  pptx.author = '天灵'
  pptx.company = '天灵'
  pptx.title = specs[0]?.title || title
  pptx.subject = '天灵智能体回复导出'

  /** 内容页统一页眉：顶部朱砂细条 + 左侧竖条 + 页标题 + 页码。 */
  const addContentSlide = (heading: string, pageNo: number) => {
    const slide = pptx.addSlide()
    slide.background = { color: 'FFFFFF' }
    slide.addShape(pptx.ShapeType.rect, {
      x: 0,
      y: 0,
      w: 10,
      h: 0.08,
      fill: { color: PRIMARY },
    })
    slide.addShape(pptx.ShapeType.rect, {
      x: 0.5,
      y: 0.4,
      w: 0.07,
      h: 0.5,
      fill: { color: PRIMARY },
    })
    slide.addText(heading, {
      x: 0.72,
      y: 0.3,
      w: 8.6,
      h: 0.7,
      fontSize: 26,
      bold: true,
      color: INK,
      fontFace: FONT,
      valign: 'middle',
      fit: 'shrink',
    })
    slide.addText(String(pageNo), {
      x: 9,
      y: 5.15,
      w: 0.6,
      h: 0.3,
      fontSize: 10,
      color: 'A79E8E',
      align: 'right',
      fontFace: FONT,
    })
    return slide
  }

  // 封面
  const cover = pptx.addSlide()
  cover.background = { color: PAPER }
  cover.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: 0,
    w: 0.18,
    h: 5.625,
    fill: { color: PRIMARY },
  })
  cover.addText('天灵 · 智能体回复', {
    x: 0.75,
    y: 0.8,
    w: 8.5,
    h: 0.4,
    fontSize: 13,
    color: MUTED,
    fontFace: FONT,
    charSpacing: 2,
  })
  cover.addText(specs[0].title, {
    x: 0.75,
    y: 1.4,
    w: 8.5,
    h: 1.95,
    fontSize: 40,
    bold: true,
    color: INK,
    fontFace: FONT,
    valign: 'top',
    fit: 'shrink',
  })
  cover.addShape(pptx.ShapeType.rect, {
    x: 0.75,
    y: 3.55,
    w: 1.2,
    h: 0.05,
    fill: { color: PRIMARY },
  })
  cover.addText(
    new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }),
    {
      x: 0.75,
      y: 3.75,
      w: 8,
      h: 0.4,
      fontSize: 14,
      color: MUTED,
      fontFace: FONT,
    },
  )
  cover.addText('天灵 · 端侧智能体办公助手', {
    x: 0.75,
    y: 4.9,
    w: 8,
    h: 0.35,
    fontSize: 11,
    color: 'A79E8E',
    fontFace: FONT,
  })

  specs.slice(1).forEach((spec, idx) => {
    const slide = addContentSlide(spec.title, idx + 2)

    if (spec.table) {
      const cols = spec.table.head.length
      const rows = [spec.table.head, ...spec.table.rows].map((cells, ri) =>
        cells.map((cell) => ({
          text: cell || ' ',
          options: {
            bold: ri === 0,
            color: ri === 0 ? 'FFFFFF' : BODY,
            fill: { color: ri === 0 ? PRIMARY : ri % 2 === 0 ? PAPER : 'FFFFFF' },
            fontFace: FONT,
            fontSize: cols > 4 ? 10 : 11,
            valign: 'middle' as const,
          },
        })),
      )
      if (rows.length) {
        slide.addTable(rows, {
          x: 0.55,
          y: 1.25,
          w: 8.9,
          colW: 8.9 / cols,
          border: { type: 'solid', color: 'E3DACB', pt: 1 },
          autoPage: false,
          fontFace: FONT,
          fontSize: 11,
          color: BODY,
        })
      }
    } else if (spec.code) {
      const lineCount = spec.code.split('\n').length
      slide.addShape(pptx.ShapeType.rect, {
        x: 0.55,
        y: 1.2,
        w: 8.9,
        h: 3.85,
        fill: { color: 'F5F2EA' },
      })
      slide.addText(spec.code, {
        x: 0.72,
        y: 1.32,
        w: 8.55,
        h: 3.6,
        fontFace: MONO,
        fontSize: lineCount > 14 ? 9 : 11,
        color: '2B2B2B',
        valign: 'top',
        margin: 0,
      })
    } else if (spec.bullets?.length) {
      slide.addText(
        spec.bullets.map((text, i) => ({
          text,
          options: {
            bullet: { characterCode: '2022' },
            breakLine: i < spec.bullets!.length - 1,
            paraSpaceAfter: 8,
          },
        })),
        {
          x: 0.72,
          y: 1.2,
          w: 8.55,
          h: 3.85,
          fontSize: 16,
          color: BODY,
          fontFace: FONT,
          valign: 'top',
          lineSpacingMultiple: 1.35,
          fit: 'shrink',
        },
      )
    }

    if (spec.notes) slide.addNotes(spec.notes)
  })

  await pptx.writeFile({ fileName: `${sanitizeFilename(specs[0]?.title || title)}.pptx` })
}
