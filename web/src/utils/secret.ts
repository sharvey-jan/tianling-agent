/**
 * API Key 等敏感配置的静态加密（Web Crypto AES-GCM）。
 *
 * 主密钥：首次使用时生成 non-extractable AES-GCM-256 CryptoKey，
 * 经结构化克隆直接存入 IndexedDB（键 'enc:key'）。
 * 已知取舍：non-extractable 只能防「拷走密文文件后在别处解密」，
 * 防不住同源脚本调用 crypto.subtle 解密——浏览器端没有更强的隔离手段，接受此风险。
 *
 * 密文格式：'enc:v1:<iv base64>:<密文 base64>'；无此前缀的值视为明文原样通过（兼容迁移）。
 */
import { objGet, objSet } from '../wasm/idb'

const ENC_KEY_ID = 'enc:key'

export const ENC_PREFIX = 'enc:v1:'

/** config 中需要落盘加密的字段（与 Go llm.Config 的 json tag 一致） */
export const SECRET_FIELDS = ['cloudApiKey', 'searchApiKey'] as const

let masterKey: CryptoKey | null = null

/** 取主密钥：IndexedDB 已存则复用；否则生成并持久化。无 IndexedDB（如单测环境）时退化为会话内密钥。 */
async function getKey(): Promise<CryptoKey> {
  if (masterKey) return masterKey
  try {
    const stored = await objGet<CryptoKey>(ENC_KEY_ID)
    if (stored instanceof CryptoKey) {
      masterKey = stored
      return stored
    }
  } catch {
    // 环境无 IndexedDB：使用会话内密钥兜底
  }
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  masterKey = key
  try {
    await objSet(ENC_KEY_ID, key)
  } catch {
    // 持久化失败则密钥仅本次会话有效：旧密文下次将无法解密（settings.load 会降级为空 Key 并提示）
    console.warn('[tianling] 加密主密钥持久化失败，本次会话内加密的密钥重启后需重新填写')
  }
  return key
}

function toB64(bytes: Uint8Array | ArrayBuffer): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let s = ''
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i])
  return btoa(s)
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function isEncrypted(v: unknown): boolean {
  return typeof v === 'string' && v.startsWith(ENC_PREFIX)
}

/** 加密：空串原样返回；输出 'enc:v1:<iv b64>:<cipher b64>'。 */
export async function encryptSecret(plain: string): Promise<string> {
  if (!plain) return ''
  const key = await getKey()
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain))
  return `${ENC_PREFIX}${toB64(iv)}:${toB64(ct)}`
}

/** 解密：无 enc 前缀的明文原样返回（供迁移）；密文损坏/主密钥不匹配时抛错，由调用方决定降级。 */
export async function decryptSecret(stored: string): Promise<string> {
  if (!stored || !stored.startsWith(ENC_PREFIX)) return stored
  const [ivB64, ctB64] = stored.slice(ENC_PREFIX.length).split(':')
  if (!ivB64 || !ctB64) throw new Error('密文格式错误')
  const key = await getKey()
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) }, key, fromB64(ctB64))
  return new TextDecoder().decode(plain)
}

type ConfigObj = Record<string, unknown>

/** 配置对象落盘加密：只加密 SECRET_FIELDS 中非空的明文值，其余字段原样保留。 */
export async function encryptConfigObject(obj: ConfigObj): Promise<ConfigObj> {
  const out: ConfigObj = { ...obj }
  for (const f of SECRET_FIELDS) {
    const v = out[f]
    if (typeof v === 'string' && v && !isEncrypted(v)) out[f] = await encryptSecret(v)
  }
  return out
}

/** 配置对象解密（解不开时降级为空串，避免把密文当 Key 使用）。 */
export async function decryptConfigObject(obj: ConfigObj): Promise<ConfigObj> {
  const out: ConfigObj = { ...obj }
  for (const f of SECRET_FIELDS) {
    const v = out[f]
    if (typeof v === 'string' && isEncrypted(v)) {
      try {
        out[f] = await decryptSecret(v)
      } catch {
        out[f] = ''
        console.warn(`[tianling] ${f} 解密失败（主密钥不匹配或已丢失），已置空，请重新填写`)
      }
    }
  }
  return out
}
