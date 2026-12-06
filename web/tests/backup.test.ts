import { describe, expect, it } from 'vitest'
import {
  backupFileName,
  BACKUP_VERSION,
  collectBackup,
  restoreBackup,
  summarizeBackup,
  validateBackup,
  type BackupIO,
} from '../src/utils/backup'
import {
  decryptConfigObject,
  decryptSecret,
  encryptConfigObject,
  encryptSecret,
  isEncrypted,
  SECRET_FIELDS,
} from '../src/utils/secret'

/** Node 20 自带 WebCrypto（globalThis.crypto.subtle）；缺失时跳过加解密相关用例。 */
const hasCrypto = typeof globalThis.crypto?.subtle?.encrypt === 'function'
const d = hasCrypto ? describe : describe.skip

/** 内存版 BackupIO，模拟 IndexedDB + localStorage。 */
function makeIO() {
  const idb = new Map<string, string>()
  const local = new Map<string, string>()
  const io: BackupIO = {
    idbGet: async (k) => idb.get(k) ?? null,
    idbSet: async (k, v) => {
      idb.set(k, v)
    },
    localGet: (k) => local.get(k) ?? null,
    localSet: (k, v) => {
      local.set(k, v)
    },
  }
  return { idb, local, io }
}

const SAMPLE_CONFIG = {
  localBaseUrl: '/api/ollama',
  localModel: 'qwen2.5:7b',
  cloudProvider: 'deepseek',
  cloudBaseUrl: '/api/deepseek',
  cloudModel: 'deepseek-chat',
  cloudApiKey: 'sk-secret-123',
  embedModel: '',
  routeMode: 'auto',
  searchProvider: 'deepseek',
  searchBaseUrl: '/api/search',
  searchApiKey: 'sk-search-456',
  mcpServers: '',
  temperature: 0.7,
}

d('secret 加解密', () => {
  it('加密后带 enc:v1 前缀且不含明文，解密还原', async () => {
    const plain = 'sk-abc-XYZ-123!@#中文'
    const enc = await encryptSecret(plain)
    expect(enc.startsWith('enc:v1:')).toBe(true)
    expect(enc).not.toContain(plain)
    expect(enc.split(':').length).toBe(4) // enc / v1 / iv / 密文
    await expect(decryptSecret(enc)).resolves.toBe(plain)
  })

  it('明文直通：无 enc 前缀原样返回', async () => {
    await expect(decryptSecret('sk-plain-key')).resolves.toBe('sk-plain-key')
    await expect(decryptSecret('')).resolves.toBe('')
    expect(isEncrypted('sk-plain-key')).toBe(false)
    expect(isEncrypted('enc:v1:aa:bb')).toBe(true)
  })

  it('密文损坏时解密抛错', async () => {
    const enc = await encryptSecret('hello')
    const bad = enc.slice(0, -6) + 'xxxxxx'
    await expect(decryptSecret(bad)).rejects.toThrow()
    await expect(decryptSecret('enc:v1:only-iv')).rejects.toThrow('密文格式错误')
  })

  it('config 对象加密只处理密钥字段，其余原样保留', async () => {
    const enc = await encryptConfigObject({ ...SAMPLE_CONFIG })
    expect(enc.localModel).toBe(SAMPLE_CONFIG.localModel)
    expect(enc.temperature).toBe(SAMPLE_CONFIG.temperature)
    for (const f of SECRET_FIELDS) expect(isEncrypted(enc[f])).toBe(true)
    const dec = await decryptConfigObject(enc)
    expect(dec.cloudApiKey).toBe(SAMPLE_CONFIG.cloudApiKey)
    expect(dec.searchApiKey).toBe(SAMPLE_CONFIG.searchApiKey)
  })

  it('config 对象解密失败时降级为空串', async () => {
    const broken = { ...SAMPLE_CONFIG, cloudApiKey: 'enc:v1:AAAA:BBBB' }
    const dec = await decryptConfigObject(broken)
    expect(dec.cloudApiKey).toBe('')
    expect(dec.localModel).toBe(SAMPLE_CONFIG.localModel)
  })
})

describe('validateBackup 备份包校验', () => {
  it('合法备份包通过', () => {
    const bundle = { app: 'tianling', version: 1, exportedAt: '2026-01-01T00:00:00Z', data: { idb: {}, local: {} } }
    expect(() => validateBackup(bundle)).not.toThrow()
  })

  it('app 不对报错', () => {
    const bundle = { app: 'other-app', version: 1, data: { idb: {}, local: {} } }
    expect(() => validateBackup(bundle)).toThrow('不是天灵备份文件')
  })

  it('version 更高报「来自更新版本」', () => {
    const bundle = { app: 'tianling', version: BACKUP_VERSION + 1, data: { idb: {}, local: {} } }
    expect(() => validateBackup(bundle)).toThrow('更新版本')
  })

  it('version 过低 / 缺失 / 非对象报错', () => {
    expect(() => validateBackup({ app: 'tianling', version: 0, data: { idb: {}, local: {} } })).toThrow('版本过旧')
    expect(() => validateBackup({ app: 'tianling', data: { idb: {}, local: {} } })).toThrow('版本号')
    expect(() => validateBackup('not an object')).toThrow('JSON 对象')
    expect(() => validateBackup([1, 2])).toThrow('JSON 对象')
    expect(() => validateBackup({ app: 'tianling', version: 1 })).toThrow('数据段')
    expect(() => validateBackup({ app: 'tianling', version: 1, data: { idb: 3, local: {} } })).toThrow('数据段损坏')
  })
})

describe('collectBackup / restoreBackup 往返', () => {
  it('收集全部数据键 + localStorage 白名单 + config', async () => {
    const { io, idb, local } = makeIO()
    idb.set('sessions', JSON.stringify({ sessions: [{ id: 's1' }], activeId: 's1' }))
    idb.set('rag:index', JSON.stringify({ docs: [{ id: 'd1' }, { id: 'd2' }] }))
    idb.set('sandbox:fs', '{"":"/"}')
    local.set('tl:reviewPlan', '1')
    const bundle = await collectBackup(io, { config: SAMPLE_CONFIG })
    expect(bundle.app).toBe('tianling')
    expect(bundle.version).toBe(1)
    expect(new Date(bundle.exportedAt).getTime()).not.toBeNaN()
    expect(Object.keys(bundle.data.idb).sort()).toEqual(
      ['config', 'rag:index', 'sandbox:fs', 'sessions'].sort(),
    )
    expect(bundle.data.local).toEqual({ 'tl:reviewPlan': '1' })
    const cfg = JSON.parse(bundle.data.idb['config'])
    expect(cfg.cloudApiKey).toBe('sk-secret-123') // 备份文件内为明文（可移植）
    const summary = summarizeBackup(bundle)
    expect(summary).toMatchObject({ sessions: 1, kbDocs: 2, hasConfig: true, hasApiKey: true, totalKeys: 5 })
  })

  it('includeSecrets=false 时剔除 API Key', async () => {
    const { io } = makeIO()
    const bundle = await collectBackup(io, { config: SAMPLE_CONFIG, includeSecrets: false })
    const cfg = JSON.parse(bundle.data.idb['config'])
    expect(cfg.cloudApiKey).toBeUndefined()
    expect(cfg.searchApiKey).toBeUndefined()
    expect(cfg.cloudModel).toBe('deepseek-chat')
  })

  it('恢复：逐键写回，config 的 Key 按本机密钥重新加密落盘', async () => {
    const src = makeIO()
    const bundle = await collectBackup(src.io, { config: SAMPLE_CONFIG })
    ;(bundle as { data: { idb: Record<string, string> } }).data.idb['sessions'] = JSON.stringify({
      sessions: [{ id: 'a' }, { id: 'b' }],
      activeId: 'a',
    })
    const dst = makeIO()
    const res = await restoreBackup(bundle, dst.io)
    expect(res).toEqual({ restored: 2, failed: 0, errors: [] }) // sessions + config
    expect(dst.idb.get('sessions')).toBe(JSON.stringify({ sessions: [{ id: 'a' }, { id: 'b' }], activeId: 'a' }))
    const cfg = JSON.parse(dst.idb.get('config')!)
    expect(isEncrypted(cfg.cloudApiKey)).toBe(true) // 加密迁移
    expect(isEncrypted(cfg.searchApiKey)).toBe(true)
    expect(cfg.cloudApiKey).not.toBe('sk-secret-123')
    await expect(decryptSecret(cfg.cloudApiKey)).resolves.toBe('sk-secret-123')
  })

  it('恢复：键级容错，单键失败继续并汇总', async () => {
    const src = makeIO()
    src.idb.set('memories', JSON.stringify([{ id: 'm1', content: '偏好简洁回复', createdAt: '', source: 'manual' }]))
    const bundle = await collectBackup(src.io, { config: SAMPLE_CONFIG })
    const dst = makeIO()
    const io: BackupIO = {
      ...dst.io,
      idbSet: async (k, v) => {
        if (k === 'memories') throw new Error('配额不足')
        await dst.io.idbSet(k, v)
      },
    }
    const res = await restoreBackup(bundle, io)
    expect(res.failed).toBe(1)
    expect(res.errors[0]).toContain('memories')
    expect(res.errors[0]).toContain('配额不足')
    expect(res.restored).toBe(1)
    expect(dst.idb.has('config')).toBe(true)
  })

  it('恢复：非法包直接抛错，不写任何键', async () => {
    const { io, idb } = makeIO()
    await expect(restoreBackup({ app: 'tianling', version: 99, data: { idb: {}, local: {} } }, io)).rejects.toThrow(
      '更新版本',
    )
    expect(idb.size).toBe(0)
  })

  it('恢复：保留键 enc:key 不允许被备份文件覆盖', async () => {
    const { io, idb } = makeIO()
    const bundle = {
      app: 'tianling',
      version: 1,
      exportedAt: '2026-01-01T00:00:00Z',
      data: { idb: { 'enc:key': '{"fake":1}' }, local: {} },
    }
    const res = await restoreBackup(bundle, io)
    expect(res.restored).toBe(0)
    expect(idb.size).toBe(0)
  })
})

describe('summarizeBackup 预览摘要', () => {
  it('按实际内容计数，缺省补 0', () => {
    const bundle = {
      app: 'tianling',
      version: 1,
      exportedAt: '2026-03-04T05:06:00Z',
      data: {
        idb: {
          sessions: JSON.stringify({ sessions: [{ id: '1' }, { id: '2' }, { id: '3' }], activeId: '1' }),
          memories: JSON.stringify([{ id: 'm1' }]),
          workflows: 'not json',
          'rag:index': JSON.stringify({ docs: [{ id: 'd1' }], order: ['d1'], chunks: [], vectors: [] }),
          config: JSON.stringify({ cloudApiKey: 'sk-x' }),
        },
        local: { 'tl:memory': '0' },
      },
    }
    expect(summarizeBackup(bundle)).toEqual({
      exportedAt: '2026-03-04T05:06:00Z',
      sessions: 3,
      memories: 1,
      artifacts: 0,
      workflows: 0,
      skillPacks: 0,
      kbDocs: 1,
      hasConfig: true,
      hasApiKey: true,
      totalKeys: 6,
    })
  })

  it('损坏的包抛错', () => {
    expect(() => summarizeBackup({ app: 'nope', version: 1, data: {} })).toThrow()
  })
})

describe('backupFileName', () => {
  it('格式为 tianling-backup-YYYYMMDD-HHmm.json', () => {
    expect(backupFileName(new Date(2026, 0, 2, 3, 4))).toBe('tianling-backup-20260102-0304.json')
    expect(backupFileName(new Date(2026, 10, 22, 13, 45))).toBe('tianling-backup-20261122-1345.json')
  })
})
