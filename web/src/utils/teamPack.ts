/**
 * 团队知识包：把知识库索引、技能包与工作流打包，用口令派生密钥加密后分享。
 * 不含会话、长期记忆、沙箱文件与 API Key，适合通过网盘/WebDAV 在同事之间同步。
 */
import { kvGet, kvSet } from '../wasm/idb'

export const PACK_KEYS = ['rag:index', 'skillpacks', 'skillpacks:enabled', 'workflows'] as const

export interface TeamPack {
  app: 'tianling'
  kind: 'team-pack'
  version: 1
  createdAt: string
  /** 键 → IndexedDB 中的原始字符串值 */
  data: Record<string, string>
}

interface Envelope {
  app: 'tianling'
  kind: 'team-pack-enc'
  version: 1
  kdf: { name: 'PBKDF2-SHA256'; iterations: number; salt: string }
  iv: string
  data: string
}

export interface PackStats {
  docs: number
  skills: number
  workflows: number
}

const ITERATIONS = 150_000

function bytesToB64(bytes: Uint8Array | ArrayBuffer): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let s = ''
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i])
  return btoa(s)
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** 读取本地可分享的数据，生成知识包（未加密）。 */
export async function buildTeamPack(): Promise<TeamPack> {
  const data: Record<string, string> = {}
  for (const key of PACK_KEYS) {
    const value = await kvGet(key)
    if (value) data[key] = value
  }
  return { app: 'tianling', kind: 'team-pack', version: 1, createdAt: new Date().toISOString(), data }
}

/** 用口令加密知识包，输出可直接保存为 .tlpack 的 JSON 文本。 */
export async function encryptTeamPack(pack: TeamPack, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt)
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(pack)),
  )
  const envelope: Envelope = {
    app: 'tianling',
    kind: 'team-pack-enc',
    version: 1,
    kdf: { name: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: bytesToB64(salt) },
    iv: bytesToB64(iv),
    data: bytesToB64(cipher),
  }
  return JSON.stringify(envelope)
}

/** 用口令解密知识包；口令错误或文件损坏时抛出可读错误。 */
export async function decryptTeamPack(text: string, password: string): Promise<TeamPack> {
  let env: Envelope
  try {
    env = JSON.parse(text) as Envelope
  } catch {
    throw new Error('不是有效的知识包文件')
  }
  if (env?.app !== 'tianling' || env?.kind !== 'team-pack-enc' || !env?.data) {
    throw new Error('不是有效的知识包文件')
  }
  try {
    const key = await deriveKey(password, b64ToBytes(env.kdf.salt))
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(env.iv) },
      key,
      b64ToBytes(env.data),
    )
    const pack = JSON.parse(new TextDecoder().decode(plain)) as TeamPack
    if (pack?.app !== 'tianling' || pack?.kind !== 'team-pack' || !pack?.data) {
      throw new Error('知识包内容不完整')
    }
    return pack
  } catch (e) {
    if ((e as Error)?.message === '知识包内容不完整') throw e
    throw new Error('口令不正确，或文件已损坏')
  }
}

/** 把知识包写回本地存储（调用方负责刷新页面以重建内存索引）。 */
export async function applyTeamPack(pack: TeamPack): Promise<number> {
  let restored = 0
  for (const key of PACK_KEYS) {
    const value = pack.data[key]
    if (typeof value !== 'string') continue
    await kvSet(key, value)
    restored++
  }
  return restored
}

/** 统计知识包规模，用于导出提示与导入确认。 */
export function packStats(pack: TeamPack): PackStats {
  const count = (key: string, pick: (v: unknown) => unknown): number => {
    try {
      const value = JSON.parse(pack.data[key] || 'null')
      const list = pick(value)
      return Array.isArray(list) ? list.length : 0
    } catch {
      return 0
    }
  }
  return {
    docs: count('rag:index', (v) => (v as { docs?: unknown })?.docs),
    skills: count('skillpacks', (v) => v),
    workflows: count('workflows', (v) => v),
  }
}
