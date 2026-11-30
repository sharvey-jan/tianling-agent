import { defineStore } from 'pinia'
import { api, type LLMConfig } from '../api/tianling'

/** 全局设置：推理配置 + 内核状态。 */
export const useSettingsStore = defineStore('settings', {
  state: () => ({
    ready: false,
    bootError: '',
    config: null as LLMConfig | null,
    settingsOpen: false,
  }),
  actions: {
    async load() {
      this.config = api.getConfig()
    },
    async save(cfg: LLMConfig) {
      api.setConfig(cfg)
      this.config = api.getConfig()
    },
  },
})
