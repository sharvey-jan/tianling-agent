/**
 * 声明式 action 执行器：把 manifest 中的按钮 / composerAction / messageAction 统一落到宿主能力上。
 *
 * 文本替换：`{{input:<id>}}` 由 PluginBlocks 渲染时用同层输入值替换；
 * `{{message}}` 由本模块在 executePluginAction 时按 ctx.message 替换（缺省原样保留）。
 * 依赖关系：动作最终调用 store（plugins / skillpacks / toast）或 bridge（kb / mcp），
 * 失败统一 toast 提示，不向上抛异常。
 */
import { usePluginStore } from '../stores/plugins'
import { useSkillPackStore } from '../stores/skillpacks'
import { useToastStore } from '../stores/toast'
import { callBridge } from './bridge'
import { emitInsertText, emitNavigate } from './bus'
import type { PluginLayout } from './layout'
import { renderMessageTemplate } from './template'
import type { PluginAction, PluginManifest } from './types'

interface KbHit {
  score: number
  text: string
  doc: string
}

/** 动作上下文：message 用于替换文本里的 `{{message}}` 占位（如消息动作）。 */
export interface PluginActionContext {
  message?: string
}

function manifestOf(pluginId: string): PluginManifest {
  const entry = usePluginStore().items.find((e) => e.manifest.id === pluginId)
  if (!entry) throw new Error('插件不存在或已被移除')
  return entry.manifest
}

/** 按需把 `{{message}}` 替换为上下文消息；缺省时原样返回以保持向后兼容。 */
function applyMessage(text: string, ctx?: PluginActionContext): string {
  return renderMessageTemplate(text, ctx?.message)
}

/**
 * 执行插件动作：先按 ctx.message 替换 `{{message}}` 占位，再分发到事件总线 / bridge / store；
 * 失败统一 toast 提示，不向 UI 抛异常。
 */
export async function executePluginAction(
  pluginId: string,
  action: PluginAction,
  ctx?: PluginActionContext,
): Promise<void> {
  const toast = useToastStore()
  const plugins = usePluginStore()
  try {
    switch (action.type) {
      case 'insertText':
        emitInsertText(applyMessage(action.text, ctx), action.submit === true)
        break
      case 'notify':
        toast.info(applyMessage(action.message, ctx))
        break
      case 'kbSearch': {
        const hits = (await callBridge(manifestOf(pluginId), 'kb.search', {
          query: action.query,
          topK: action.topK,
        })) as KbHit[]
        toast.success(`知识库检索完成：命中 ${Array.isArray(hits) ? hits.length : 0} 条`)
        break
      }
      case 'kbIngest': {
        const title = applyMessage(action.title, ctx)
        await callBridge(manifestOf(pluginId), 'kb.ingest', {
          title,
          text: applyMessage(action.text, ctx),
        })
        toast.success(`已写入知识库：${title}`)
        break
      }
      case 'setSkill': {
        const packs = useSkillPackStore()
        await packs.load()
        const pack = packs.packs.find((p) => p.name === action.name)
        if (!pack) throw new Error(`未找到技能包：${action.name}`)
        if (pack.enabled !== action.enabled) packs.togglePack(pack.id)
        toast.success(`技能「${action.name}」已${action.enabled ? '启用' : '停用'}`)
        break
      }
      case 'switchTab':
        emitNavigate(action.tab)
        break
      case 'setLayout': {
        const partial: PluginLayout = {}
        if (action.sidebarWidth !== undefined) partial.sidebarWidth = action.sidebarWidth
        if (action.contentWidth !== undefined) partial.contentWidth = action.contentWidth
        if (action.accent !== undefined) partial.accent = action.accent
        if (action.sidebarCollapsed !== undefined) partial.sidebarCollapsed = action.sidebarCollapsed
        if (action.backgroundImage !== undefined) partial.backgroundImage = action.backgroundImage
        if (action.backgroundOpacity !== undefined) partial.backgroundOpacity = action.backgroundOpacity
        plugins.setLayout(partial)
        plugins.applyLayout()
        break
      }
      default: {
        const exhaustive: never = action
        throw new Error(`不支持的动作：${JSON.stringify(exhaustive)}`)
      }
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e))
  }
}
