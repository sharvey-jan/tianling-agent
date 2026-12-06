/**
 * 从模型回复中提取可安装的插件清单。
 *
 * 只识别 ```json 围栏代码块（忽略 js 等其它语言块），逐块 JSON.parse 后交给
 * validateManifest 校验；相同插件 id 只保留首个，解析/校验失败项保留 raw + error 供排查。
 * 结果供 PluginDev 的安装卡片使用，本模块不做安装副作用。
 */
import { validateManifest } from './validate'
import type { PluginManifest } from './types'

/** 从模型回复中提取出的插件候选（解析失败时只保留 raw 与 error）。 */
export interface PluginCandidate {
  raw: string
  manifest?: PluginManifest
  error?: string
}

/** 匹配 ```json / ```JSON / ``` json 围栏，忽略 ```js 等其它语言块。 */
const JSON_BLOCK_RE = /```[ \t]*json\b[ \t]*\r?\n?([\s\S]*?)```/gi

/**
 * 提取回复文本里的全部可安装插件。
 * - 逐个解析 json 代码块并校验 manifest
 * - 相同插件 id 只保留第一个
 * - 无 json 代码块时返回空数组
 */
export function extractPluginCandidates(text: string): PluginCandidate[] {
  const out: PluginCandidate[] = []
  const seen = new Set<string>()
  const re = new RegExp(JSON_BLOCK_RE.source, JSON_BLOCK_RE.flags)
  let match: RegExpExecArray | null
  while ((match = re.exec(String(text ?? '')))) {
    const raw = (match[1] ?? '').trim()
    if (!raw) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (e) {
      out.push({ raw, error: `JSON 解析失败：${e instanceof Error ? e.message : String(e)}` })
      continue
    }
    const res = validateManifest(parsed)
    if (!res.ok) {
      out.push({ raw, error: res.error })
      continue
    }
    if (seen.has(res.manifest.id)) continue
    seen.add(res.manifest.id)
    out.push({ raw, manifest: res.manifest })
  }
  return out
}
