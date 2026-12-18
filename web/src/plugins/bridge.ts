/**
 * 插件沙箱桥（父窗口侧）：iframe 内的 window.tianlingPlugin 通过 postMessage 发起受限调用，
 * 本模块按 BRIDGE_METHOD_PERMISSION 权限矩阵校验 manifest 权限后分发到 store / api / 事件总线 /
 * 文件 / 网络 / 后台任务。
 *
 * 协议：请求 { __tlPlugin: 1, pluginId, requestId, method, params }，回包 { __tlPlugin: 1, requestId, ok, data?, error? }。
 * 约定：只在主线程执行（依赖 Vue store 与 DOM 事件）；不信任 iframe 传来的 pluginId 与参数，逐项校验；
 * 所有异常转为 error 字符串回包，不向全局抛错。
 */
import { kvDel, kvGet, kvSet } from '../wasm/idb'
import { api } from '../api/tianling'
import { usePluginStore } from '../stores/plugins'
import { useSettingsStore } from '../stores/settings'
import { useSkillPackStore } from '../stores/skillpacks'
import { useTaskStore, type PluginTaskInfo } from '../stores/tasks'
import { useToastStore } from '../stores/toast'
import { emitInsertText } from './bus'
import { pluginList, pluginRead, pluginRemove, pluginWrite } from './fs'
import type { PluginLayout } from './layout'
import { pluginFetch } from './net'
import { runTask } from './scheduler'
import type { PluginManifest, PluginPermission } from './types'

/** 沙箱桥接方法 → 所需权限。父窗口按此矩阵放行。 */
export const BRIDGE_METHOD_PERMISSION: Record<string, PluginPermission> = {
  'storage.get': 'storage',
  'storage.set': 'storage',
  'storage.remove': 'storage',
  'skills.list': 'skills:read',
  'kb.search': 'kb:search',
  'kb.ingest': 'kb:ingest',
  'mcp.list': 'mcp:read',
  'mcp.set': 'mcp:write',
  'chat.insert': 'chat:insert',
  'chat.send': 'chat:send',
  notify: 'notify',
  'layout.set': 'layout',
  'fs.read': 'fs:read',
  'fs.write': 'fs:write',
  'fs.list': 'fs:read',
  'fs.remove': 'fs:write',
  'net.fetch': 'net',
  'tasks.list': 'tasks',
  'tasks.create': 'tasks',
  'tasks.update': 'tasks',
  'tasks.remove': 'tasks',
  'tasks.run': 'tasks',
  'tasks.logs': 'tasks',
}

function asParams(params: unknown): Record<string, unknown> {
  return params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {}
}

function needString(v: unknown, name: string, allowEmpty = false): string {
  if (typeof v !== 'string' || (!allowEmpty && !v.trim())) {
    throw new Error(`参数 ${name} 必须${allowEmpty ? '' : '是非空'}字符串`)
  }
  return v
}

function needKey(params: Record<string, unknown>): string {
  const key = needString(params.key, 'key')
  if (key.length > 200) throw new Error('参数 key 不能超过 200 字符')
  return key
}

function storageKey(pluginId: string, key: string): string {
  return `plugin:${pluginId}:${key}`
}

function readMcpServers(): unknown[] {
  const raw = useSettingsStore().config?.mcpServers
  if (!raw) return []
  try {
    const data = JSON.parse(raw)
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

/** 任务摘要（不暴露步骤细节，避免把大段内容塞进沙箱）。 */
function taskBrief(t: PluginTaskInfo) {
  return {
    id: t.def.id,
    name: t.def.name,
    source: t.source,
    schedule: t.def.schedule,
    steps: t.def.steps.length,
    enabled: t.state.enabled,
    nextRunAt: t.state.nextRunAt ?? null,
    lastRunAt: t.state.lastRunAt ?? null,
    lastStatus: t.state.lastStatus ?? null,
    lastError: t.state.lastError ?? null,
    runs: t.state.runs,
  }
}

/**
 * 执行一次受限桥接调用。无权限或参数非法时抛错（由消息处理器转成 error 字符串）。
 */
export async function callBridge(manifest: PluginManifest, method: string, params: unknown): Promise<unknown> {
  const permission = BRIDGE_METHOD_PERMISSION[method]
  if (!permission) throw new Error(`不支持的插件接口：${method}`)
  if (!manifest.permissions.includes(permission)) throw new Error(`插件缺少权限 ${permission}`)
  const p = asParams(params)

  switch (method) {
    case 'storage.get': {
      const key = needKey(p)
      return kvGet(storageKey(manifest.id, key))
    }
    case 'storage.set': {
      const key = needKey(p)
      const value = typeof p.value === 'string' ? p.value : JSON.stringify(p.value ?? null)
      await kvSet(storageKey(manifest.id, key), value)
      return { ok: true }
    }
    case 'storage.remove': {
      const key = needKey(p)
      await kvDel(storageKey(manifest.id, key))
      return { ok: true }
    }
    case 'skills.list': {
      const store = useSkillPackStore()
      await store.load()
      return store.packs.map(({ id, name, enabled }) => ({ id, name, enabled }))
    }
    case 'kb.search': {
      const query = needString(p.query, 'query')
      const topK = typeof p.topK === 'number' && Number.isFinite(p.topK) ? Math.min(50, Math.max(1, Math.round(p.topK))) : 4
      const hits = await api.ragSearch(query, topK)
      return hits.map((h) => ({ score: h.score, text: h.chunk.text, doc: h.doc }))
    }
    case 'kb.ingest': {
      const title = needString(p.title, 'title')
      const text = needString(p.text, 'text', true)
      await api.ingestText(title, text)
      return { ok: true }
    }
    case 'mcp.list':
      return readMcpServers()
    case 'mcp.set': {
      const servers = p.servers
      if (!Array.isArray(servers)) throw new Error('参数 servers 必须是数组')
      servers.forEach((s, i) => {
        if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error(`servers[${i}] 必须是对象`)
        const rec = s as Record<string, unknown>
        if (typeof rec.name !== 'string' || !rec.name.trim()) throw new Error(`servers[${i}].name 必须是非空字符串`)
      })
      const settings = useSettingsStore()
      if (!settings.config) throw new Error('设置尚未加载，无法保存 MCP 服务器')
      await settings.save({ ...settings.config, mcpServers: JSON.stringify(servers) })
      return { ok: true }
    }
    case 'chat.insert': {
      const text = needString(p.text, 'text', true)
      emitInsertText(text, p.submit === true)
      return { ok: true }
    }
    case 'chat.send': {
      const text = needString(p.text, 'text')
      emitInsertText(text, true)
      return { ok: true }
    }
    case 'notify': {
      const message = needString(p.message, 'message')
      useToastStore().info(message)
      return { ok: true }
    }
    case 'layout.set': {
      const layout: PluginLayout = {}
      if (p.sidebarWidth !== undefined) layout.sidebarWidth = p.sidebarWidth as number
      if (p.contentWidth !== undefined) layout.contentWidth = p.contentWidth as number
      if (p.accent !== undefined) layout.accent = p.accent as string
      if (p.sidebarCollapsed !== undefined) layout.sidebarCollapsed = p.sidebarCollapsed as boolean
      if (p.backgroundImage !== undefined) layout.backgroundImage = p.backgroundImage as string
      if (p.backgroundOpacity !== undefined) layout.backgroundOpacity = p.backgroundOpacity as number
      const store = usePluginStore()
      store.setLayout(layout)
      store.applyLayout()
      return { ok: true }
    }
    case 'fs.read':
      return pluginRead(manifest, p.path)
    case 'fs.write':
      return pluginWrite(manifest, p.path, p.content)
    case 'fs.list':
      return pluginList(manifest, p.path)
    case 'fs.remove':
      return pluginRemove(manifest, p.path)
    case 'net.fetch': {
      const headers = p.headers
      if (headers !== undefined && (headers === null || typeof headers !== 'object' || Array.isArray(headers))) {
        throw new Error('参数 headers 必须是对象')
      }
      return pluginFetch(manifest, {
        url: needString(p.url, 'url'),
        method: typeof p.method === 'string' ? p.method : undefined,
        headers: headers as Record<string, string> | undefined,
        body: typeof p.body === 'string' ? p.body : undefined,
      })
    }
    case 'tasks.list': {
      const tasks = useTaskStore()
      await tasks.load()
      return tasks.tasksOf(manifest).map(taskBrief)
    }
    case 'tasks.create': {
      const tasks = useTaskStore()
      await tasks.load()
      const def = await tasks.create(manifest, p.task ?? p)
      const info = tasks.find(manifest, def.id)
      return info ? taskBrief(info) : { id: def.id, name: def.name }
    }
    case 'tasks.update': {
      const tasks = useTaskStore()
      await tasks.load()
      const id = needString(p.id, 'id')
      return taskBrief(await tasks.update(manifest, id, p))
    }
    case 'tasks.remove': {
      const tasks = useTaskStore()
      await tasks.load()
      await tasks.remove(manifest, needString(p.id, 'id'))
      return { ok: true }
    }
    case 'tasks.run': {
      const id = needString(p.id, 'id')
      return runTask(manifest.id, id, 'manual')
    }
    case 'tasks.logs': {
      const tasks = useTaskStore()
      await tasks.load()
      const id = typeof p.id === 'string' && p.id ? p.id : undefined
      const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? p.limit : 50
      return tasks.logsOf(manifest.id, id, limit)
    }
    default:
      throw new Error(`不支持的插件接口：${method}`)
  }
}

interface BridgeRequest {
  __tlPlugin: 1
  pluginId: string
  requestId: string | number
  method: string
  params?: unknown
}

interface BridgeResponse {
  __tlPlugin: 1
  requestId: string | number
  ok: boolean
  data?: unknown
  error?: string
}

function reply(source: MessageEventSource | null, res: BridgeResponse): void {
  const target = source as Window | null
  if (!target || typeof target.postMessage !== 'function') return
  try {
    target.postMessage(res, '*')
  } catch {
    // 目标窗口已销毁：忽略
  }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * 父窗口侧消息处理器：处理沙箱 iframe 的同源消息协议。
 * 只信任 isTrustedSource 判定的窗口；任何错误都以 error 字符串回包，不抛到全局。
 */
export function createMessageHandler(opts: {
  getManifest: () => PluginManifest | undefined
  isTrustedSource: (src: MessageEventSource | null) => boolean
}): (ev: MessageEvent) => void {
  return (ev: MessageEvent) => {
    try {
      const data = ev.data
      if (!data || typeof data !== 'object' || (data as { __tlPlugin?: unknown }).__tlPlugin !== 1) return
      if (!opts.isTrustedSource(ev.source)) return

      const req = data as Partial<BridgeRequest>
      const requestId = req.requestId
      if (typeof requestId !== 'string' && typeof requestId !== 'number') return
      if (typeof req.pluginId !== 'string' || typeof req.method !== 'string') {
        reply(ev.source, { __tlPlugin: 1, requestId, ok: false, error: '插件调用参数不完整（缺少 pluginId / method）' })
        return
      }

      const manifest = opts.getManifest()
      if (!manifest || manifest.id !== req.pluginId) {
        reply(ev.source, { __tlPlugin: 1, requestId, ok: false, error: `插件标识不匹配：${req.pluginId}` })
        return
      }

      void callBridge(manifest, req.method, req.params).then(
        (result) => reply(ev.source, { __tlPlugin: 1, requestId, ok: true, data: result }),
        (e) => reply(ev.source, { __tlPlugin: 1, requestId, ok: false, error: errorText(e) }),
      )
    } catch (e) {
      try {
        const requestId = (ev.data as Partial<BridgeRequest> | null)?.requestId
        if (typeof requestId === 'string' || typeof requestId === 'number') {
          reply(ev.source, { __tlPlugin: 1, requestId, ok: false, error: errorText(e) })
        }
      } catch {
        // 忽略
      }
    }
  }
}
