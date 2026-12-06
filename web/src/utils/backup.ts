/**
 * 全量数据备份 / 恢复（纯函数）。
 * 存储访问经 BackupIO 注入：默认走真实 IndexedDB + localStorage，单测可传入内存实现。
 *
 * 备份键清单（全量扫描所得）：
 * - IndexedDB（库 tianling / store kv）：
 *   sessions（会话）、memories（长期记忆）、artifacts（工作记录）、workflows（工作流）、
 *   skillpacks（技能包）、skillpacks:enabled（技能包模板状态）、rag:index（知识库索引，Go 写入）、
 *   sandbox:fs / sandbox:versions（沙箱文件与历史快照，Go 写入）、config（推理配置，Go 写入，可选导出）
 * - localStorage：tl:reviewPlan（深度模式计划确认开关）、tl:memory（长期记忆总开关）
 *
 * 备份文件中的 config 以明文 Key 保存（可移植：换机器也能恢复）；恢复时按本机主密钥重新加密落盘。
 */
import { kvGet, kvSet } from '../wasm/idb'
import type { LLMConfig } from '../api/tianling'
import { encryptSecret, isEncrypted, SECRET_FIELDS } from './secret'
import { downloadBlob } from './export'

export const BACKUP_APP = 'tianling'
export const BACKUP_VERSION = 1
export const BACKUP_CONFIG_KEY = 'config'

/** 除 config 外的 IndexedDB 备份键 */
export const BACKUP_IDB_KEYS = [
  'sessions',
  'memories',
  'artifacts',
  'workflows',
  'skillpacks',
  'skillpacks:enabled',
  'plugins',
  'plugins:layout',
  'rag:index',
  'sandbox:fs',
  'sandbox:versions',
] as const

/** localStorage 白名单键 */
export const BACKUP_LOCAL_KEYS = ['tl:reviewPlan', 'tl:memory'] as const

/** 恢复时禁止覆盖的保留键：加密主密钥不可由备份文件写入 */
const PROTECTED_IDB_KEYS = new Set(['enc:key'])

export interface BackupBundle {
  app: 'tianling'
  version: number
  exportedAt: string
  data: {
    /** 键 → 原始 JSON 字符串（与存储内容一致） */
    idb: Record<string, string>
    /** 键 → 原始字符串值 */
    local: Record<string, string>
  }
}

/** 存储访问抽象（便于单测注入内存实现） */
export interface BackupIO {
  idbGet(key: string): Promise<string | null>
  idbSet(key: string, val: string): Promise<void>
  localGet(key: string): string | null
  localSet(key: string, val: string): void
}

export const backupIO: BackupIO = {
  idbGet: (k) => kvGet(k),
  idbSet: (k, v) => kvSet(k, v),
  localGet: (k) => localStorage.getItem(k),
  localSet: (k, v) => localStorage.setItem(k, v),
}

export interface CollectOptions {
  /** 当前配置（由 settings store 提供，内存中 Key 为明文）；为空时不导出 config */
  config?: LLMConfig | null
  /** 是否把 API Key 写入备份（false 时从 config 副本剔除） */
  includeSecrets?: boolean
}

/** 收集备份包：读取全部数据键 + localStorage 白名单 + config。 */
export async function collectBackup(io: BackupIO = backupIO, opts: CollectOptions = {}): Promise<BackupBundle> {
  const idb: Record<string, string> = {}
  for (const k of BACKUP_IDB_KEYS) {
    const v = await io.idbGet(k)
    if (v !== null && v !== undefined) idb[k] = v
  }
  if (opts.config) {
    const copy: Record<string, unknown> = JSON.parse(JSON.stringify(opts.config))
    if (opts.includeSecrets === false) {
      for (const f of SECRET_FIELDS) delete copy[f]
    }
    idb[BACKUP_CONFIG_KEY] = JSON.stringify(copy)
  }
  const local: Record<string, string> = {}
  for (const k of BACKUP_LOCAL_KEYS) {
    const v = io.localGet(k)
    if (v !== null && v !== undefined) local[k] = v
  }
  return {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    data: { idb, local },
  }
}

/** 校验备份包结构；不合法抛错（错误信息面向用户）。 */
export function validateBackup(bundle: unknown): asserts bundle is BackupBundle {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    throw new Error('不是有效的备份文件（应为 JSON 对象）')
  }
  const b = bundle as Record<string, unknown>
  if (b.app !== BACKUP_APP) throw new Error('不是天灵备份文件')
  if (typeof b.version !== 'number') throw new Error('备份文件缺少版本号')
  if (b.version > BACKUP_VERSION) throw new Error('备份来自更新版本的应用，请先升级天灵后再导入')
  if (b.version < BACKUP_VERSION) throw new Error(`备份版本过旧（v${b.version}），无法导入`)
  const data = b.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('备份文件缺少数据段')
  for (const part of ['idb', 'local'] as const) {
    const v = (data as Record<string, unknown>)[part]
    if (v !== undefined && (typeof v !== 'object' || v === null || Array.isArray(v))) {
      throw new Error(`备份文件数据段损坏（${part}）`)
    }
  }
}

export interface RestoreResult {
  restored: number
  failed: number
  errors: string[]
}

/** 恢复备份：逐键写回，键级容错（单键失败收集错误继续）。config 的 Key 按本机密钥加密后落盘。 */
export async function restoreBackup(bundle: unknown, io: BackupIO = backupIO): Promise<RestoreResult> {
  validateBackup(bundle)
  const { idb, local } = bundle.data
  const errors: string[] = []
  let restored = 0
  let failed = 0

  const run = async (key: string, write: () => Promise<void> | void) => {
    try {
      await write()
      restored++
    } catch (e) {
      failed++
      errors.push(`${key}：${(e as Error)?.message || String(e)}`)
    }
  }

  for (const [key, value] of Object.entries(idb)) {
    if (PROTECTED_IDB_KEYS.has(key)) continue
    if (key === BACKUP_CONFIG_KEY) {
      // 恢复配置走加密迁移：Key 字段以当前设备主密钥加密后再落盘
      await run(key, async () => {
        const obj = JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as Record<string, unknown>
        for (const f of SECRET_FIELDS) {
          const v = obj[f]
          if (typeof v === 'string' && v && !isEncrypted(v)) obj[f] = await encryptSecret(v)
        }
        await io.idbSet(key, JSON.stringify(obj))
      })
      continue
    }
    await run(key, () => io.idbSet(key, typeof value === 'string' ? value : JSON.stringify(value)))
  }
  for (const [key, value] of Object.entries(local)) {
    await run(key, () => io.localSet(key, String(value)))
  }
  return { restored, failed, errors }
}

export interface BackupSummary {
  exportedAt: string
  sessions: number
  memories: number
  artifacts: number
  workflows: number
  skillPacks: number
  kbDocs: number
  hasConfig: boolean
  hasApiKey: boolean
  totalKeys: number
}

function parseJSON(raw: string | undefined): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/** 数组长度统计：直接数组或对象内指定数组字段，取不到按 0。 */
function listLen(raw: string | undefined, prop?: string): number {
  const v = parseJSON(raw)
  const arr = prop && v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[prop] : v
  return Array.isArray(arr) ? arr.length : 0
}

/** 解析备份包生成导入前预览摘要（内部先做结构校验）。 */
export function summarizeBackup(bundle: unknown): BackupSummary {
  validateBackup(bundle)
  const { idb, local } = bundle.data
  const sessions = parseJSON(idb['sessions']) as { sessions?: unknown } | null
  const cfg = parseJSON(idb[BACKUP_CONFIG_KEY]) as Record<string, unknown> | null
  return {
    exportedAt: bundle.exportedAt ?? '',
    sessions: Array.isArray(sessions?.sessions) ? sessions.sessions.length : 0,
    memories: listLen(idb['memories']),
    artifacts: listLen(idb['artifacts']),
    workflows: listLen(idb['workflows']),
    skillPacks: listLen(idb['skillpacks']),
    kbDocs: listLen(idb['rag:index'], 'docs'),
    hasConfig: !!cfg,
    hasApiKey: !!(cfg && typeof cfg['cloudApiKey'] === 'string' && cfg['cloudApiKey']),
    totalKeys: Object.keys(idb).length + Object.keys(local).length,
  }
}

/** 备份文件名：tianling-backup-YYYYMMDD-HHmm.json */
export function backupFileName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `tianling-backup-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`
}

/** 触发浏览器下载备份 JSON 文件。 */
export function downloadBackup(bundle: BackupBundle): void {
  downloadBlob(backupFileName(), new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }))
}
