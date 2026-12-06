import { describe, expect, it } from 'vitest'
import { PROVIDER_PRESETS, providerName } from '../src/utils/providers'

describe('PROVIDER_PRESETS', () => {
  it('包含常见厂家且 id 唯一', () => {
    const ids = PROVIDER_PRESETS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ['deepseek', 'openai', 'claude', 'qwen', 'glm', 'moonshot', 'minimax', 'mimo', 'custom']) {
      expect(ids).toContain(id)
    }
  })

  it('非自定义厂家都有默认 baseUrl 与 model', () => {
    for (const p of PROVIDER_PRESETS) {
      if (p.id === 'custom') continue
      expect(p.baseUrl, p.id).toBeTruthy()
      expect(p.model, p.id).toBeTruthy()
    }
  })

  it('协议只有 openai / anthropic 两种', () => {
    for (const p of PROVIDER_PRESETS) {
      expect(['openai', 'anthropic']).toContain(p.protocol)
    }
  })
})

describe('providerName', () => {
  it('按 id 返回厂家显示名', () => {
    expect(providerName('deepseek')).toBe('DeepSeek')
    expect(providerName('claude')).toBe('Claude')
    expect(providerName('qwen')).toBe('通义千问')
  })

  it('未知 id 返回原值，空值返回兜底文案', () => {
    expect(providerName('unknown-id')).toBe('unknown-id')
    expect(providerName(undefined)).toBe('在线推理')
  })
})
