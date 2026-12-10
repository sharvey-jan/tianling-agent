/**
 * RTF 文本提取（按需加载）：剥离控制词，还原 \uN Unicode 转义与 \'hh 十六进制
 * 字节。中文 RTF（\ansicpg936）的 \'hh 字节按 GBK 解码——浏览器 TextDecoder
 * 原生支持 gbk，无需自带码表。
 */

/** 连续 \'hh 高位字节序列按 GBK 解码（浏览器原生支持）。 */
function decodeGBK(bytes: number[]): string {
  try {
    return new TextDecoder('gbk').decode(new Uint8Array(bytes))
  } catch {
    return ''
  }
}

/** 提取 RTF 纯文本。 */
export function extractRtfText(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data)
  // 快速校验 RTF 魔数 {\rtf
  if (!(bytes[0] === 0x7b && bytes[1] === 0x5c && bytes[2] === 0x72)) {
    throw new Error('不是有效的 RTF 文档')
  }
  // 解码为 latin1 保留原始字节，逐字符解析
  const src = new TextDecoder('latin1').decode(bytes)
  const out: string[] = []
  let pendingHigh: number[] = [] // 连续 \'hh 高位字节，凑对后按 GBK 解码
  let depth = 0
  let skipGroup = 0 // 整组丢弃的组深度（字体表/颜色表/图片等）
  let ucCount = 1 // \ucN：每个 \uN 之后要跳过的 ANSI 回退字符数
  let skipNext = 0 // \uN 后剩余待跳过的回退字符数
  let i = 0

  const flushHigh = () => {
    if (pendingHigh.length) {
      out.push(decodeGBK(pendingHigh))
      pendingHigh = []
    }
  }

  while (i < src.length) {
    const c = src[i]
    if (c === '{') {
      flushHigh()
      depth++
      i++
    } else if (c === '}') {
      flushHigh()
      if (skipGroup > 0 && depth === skipGroup) skipGroup = 0
      if (depth > 0) depth--
      i++
    } else if (c === '\\') {
      const next = src[i + 1]
      if (next === '\\' || next === '{' || next === '}') {
        flushHigh()
        if (skipGroup === 0) out.push(next)
        i += 2
      } else if (next === '~') {
        flushHigh()
        if (skipGroup === 0) out.push(' ')
        i += 2
      } else if (next === "'") {
        const b = parseInt(src.slice(i + 2, i + 4), 16)
        if (!Number.isNaN(b)) {
          if (skipGroup === 0) {
            if (b >= 0x80) {
              // GBK 高位字节攒够后解码；\uN 回退字节则直接跳过
              if (skipNext > 0) skipNext--
              else pendingHigh.push(b)
            } else {
              flushHigh()
              if (skipNext > 0) skipNext--
              else out.push(String.fromCharCode(b))
            }
          }
        }
        i += 4
      } else {
        flushHigh()
        // 控制词：字母序列 + 可选数字 + 可选空格
        let j = i + 1
        while (j < src.length && /[a-zA-Z]/.test(src[j])) j++
        const word = src.slice(i + 1, j)
        let k = j
        if (src[k] === '-' || /[0-9]/.test(src[k] ?? '')) {
          k++
          while (k < src.length && /[0-9]/.test(src[k])) k++
        }
        const num = src.slice(j, k)
        if (src[k] === ' ') k++
        if (skipGroup === 0) {
          if (word === 'u' && num) {
            // \uN Unicode 转义（负数按 16 位补码回绕）；其后跟随的 \ucN 个
            // 回退字符（ANSI 近似字符，默认 1 个）按规范跳过
            let n = parseInt(num, 10)
            if (n < 0) n += 65536
            if (n >= 0x20 && n !== 0x7f) out.push(String.fromCharCode(n))
            skipNext = ucCount
          } else if (word === 'uc') {
            ucCount = parseInt(num || '1', 10) || 0
          } else if (word === 'par' || word === 'line' || word === 'sect' || word === 'page') {
            out.push('\n')
          } else if (word === 'tab') {
            out.push('\t')
          } else if (SKIP_WORDS.has(word)) {
            skipGroup = depth > 0 ? depth : -1 // 从当前层到配对 } 全部丢弃
          }
        }
        i = k
      }
    } else if (c === '\n' || c === '\r') {
      flushHigh()
      i++ // RTF 源码换行不是段落（\par 才是）
    } else {
      if (skipGroup === 0) {
        if (skipNext > 0) {
          skipNext-- // \uN 的 ANSI 回退字符
        } else {
          flushHigh()
          out.push(c)
        }
      }
      i++
    }
  }
  flushHigh()
  const text = out.join('').trim()
  if (!text) throw new Error('RTF 中未提取到文字')
  return text
}

/** 需要连同整个大括号组一起丢弃的控制词（字体表、颜色表、图片等非正文）。 */
const SKIP_WORDS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'themedata',
  'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl',
  'latentstyles', 'datastore', 'revtbl', 'colorschememapping', 'kgproptbl',
])
