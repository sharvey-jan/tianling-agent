import { defineStore } from 'pinia'
import { kvGet, kvSet } from '../wasm/idb'
import { api, type LLMConfig } from '../api/tianling'
import { decryptConfigObject, encryptConfigObject, isEncrypted, SECRET_FIELDS } from '../utils/secret'

/** 与 Go 内核 keyConfig 一致的落盘键 */
const CONFIG_KEY = 'config'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type ConfigRec = Record<string, unknown>

/** 全局设置：推理配置 + 内核状态。API Key 落盘为密文（AES-GCM），内存与发往内核的负载始终为明文。 */
export const useSettingsStore = defineStore('settings', {
  state: () => ({
    ready: false,
    bootError: '',
    config: null as LLMConfig | null,
    settingsOpen: false,
    /** 打开设置时定位到的标签页（'route' | 'local' | 'cloud' …） */
    settingsTab: 'route',
  }),
  actions: {
    /** 打开设置，可直接跳到某个标签页（如引导卡片的「在线推理」）。 */
    openSettings(tab = 'route') {
      this.settingsTab = tab
      this.settingsOpen = true
    },
    async load() {
      const raw = api.getConfig()
      const rec = raw as unknown as ConfigRec
      // 内核落盘的 Key 是密文：解密进内存（无 enc 前缀的明文原样通过，兼容旧数据）
      const hadCipher = SECRET_FIELDS.some((f) => isEncrypted(rec[f]))
      this.config = (await decryptConfigObject({ ...rec })) as unknown as LLMConfig
      if (hadCipher) {
        // 内核内存里还是密文（启动时读到的是落盘密文）：立即以明文回灌，保证推理调用可用
        api.setConfig(this.config)
      }
      // 迁移：旧版本明文落盘 → 加密；本 Boot 内核刚回写明文 → 覆盖为密文
      void this.persistEncryptedConfig()
    },
    async save(cfg: LLMConfig) {
      // 发给内核的永远是明文（内核需要明文 Key 调用推理接口）
      api.setConfig(cfg)
      this.config = cfg
      await this.persistEncryptedConfig()
    },
    /**
     * 把 IndexedDB 'config' 键覆盖为「Key 字段已加密」的版本。
     * 内核每次 setConfig 都会异步把明文写进该键，这里等待其落定后再覆盖，避免竞态回写明文。
     */
    async persistEncryptedConfig() {
      try {
        const cfg = this.config
        if (!cfg) return
        const rec = cfg as unknown as ConfigRec
        const hasPlain = SECRET_FIELDS.some((f) => typeof rec[f] === 'string' && rec[f] && !isEncrypted(rec[f]))
        if (!hasPlain) return // 未配置 Key 或已是密文：无需覆盖
        const match = (stored: string | null) => {
          try {
            const obj = JSON.parse(stored || '') as ConfigRec
            return SECRET_FIELDS.every((f) => {
              const a = obj[f]
              const b = rec[f]
              return (typeof a === 'string' ? a : '') === (typeof b === 'string' ? b : '')
            })
          } catch {
            return false
          }
        }
        for (let i = 0; i < 8 && !match(await kvGet(CONFIG_KEY)); i++) await sleep(50)
        const raw = await kvGet(CONFIG_KEY)
        const obj = JSON.parse(raw ?? JSON.stringify(cfg)) as ConfigRec
        const encJson = JSON.stringify(await encryptConfigObject(obj))
        if (encJson !== raw) await kvSet(CONFIG_KEY, encJson)
      } catch {
        // 加密落盘失败时保留内核已写入的明文（与历史行为一致），不影响使用
        console.warn('[tianling] 配置加密落盘失败，暂以明文保存')
      }
    },
  },
})
