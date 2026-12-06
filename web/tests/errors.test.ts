import { describe, expect, it } from 'vitest'
import { friendlyError } from '../src/utils/errors'

describe('friendlyError', () => {
  it('未配置 Key 时引导去设置', () => {
    const text = friendlyError('未配置 DeepSeek API Key')
    expect(text).toContain('设置')
    expect(text).toContain('API Key')
  })

  it('鉴权失败给出可操作提示', () => {
    expect(friendlyError('HTTP 401 Unauthorized')).toContain('API Key 不正确')
  })

  it('限流与额度不足分别提示', () => {
    expect(friendlyError('HTTP 429 rate limit')).toContain('频繁')
    expect(friendlyError('insufficient quota')).toContain('额度')
  })

  it('上下文超长提示精简内容', () => {
    expect(friendlyError('maximum context length exceeded')).toContain('内容太长')
  })

  it('Ollama 未启动优先于通用网络错误', () => {
    const text = friendlyError('Ollama connection refused at 11434')
    expect(text).toContain('Ollama')
    expect(text).not.toContain('网络连接失败')
  })

  it('未知错误原样保留，空错误给出兜底文案', () => {
    expect(friendlyError('some unexpected failure')).toBe('some unexpected failure')
    expect(friendlyError('')).toContain('稍后重试')
  })
})
