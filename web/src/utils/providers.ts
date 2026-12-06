/** 在线推理厂家预设：选择后自动填充代理地址与默认模型。 */
export interface ProviderPreset {
  id: string
  label: string
  baseUrl: string
  model: string
  protocol: 'openai' | 'anthropic'
  hint?: string
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: '/api/deepseek', model: 'deepseek-chat', protocol: 'openai' },
  { id: 'openai', label: 'OpenAI GPT', baseUrl: '/api/openai', model: 'gpt-4o', protocol: 'openai' },
  { id: 'claude', label: 'Claude', baseUrl: '/api/claude', model: 'claude-sonnet-4-5', protocol: 'anthropic' },
  { id: 'qwen', label: '通义千问', baseUrl: '/api/qwen', model: 'qwen-plus', protocol: 'openai' },
  { id: 'glm', label: '智谱 GLM', baseUrl: '/api/glm', model: 'glm-4-plus', protocol: 'openai' },
  { id: 'moonshot', label: 'Kimi', baseUrl: '/api/moonshot', model: 'moonshot-v1-8k', protocol: 'openai' },
  { id: 'minimax', label: 'MiniMax', baseUrl: '/api/minimax', model: 'MiniMax-Text-01', protocol: 'openai' },
  { id: 'mimo', label: '小米 MiMo', baseUrl: '/api/mimo', model: 'mimo-v2.5-pro', protocol: 'openai' },
  { id: 'custom', label: '自定义', baseUrl: '', model: '', protocol: 'openai' },
]

export function providerName(id?: string): string {
  return PROVIDER_PRESETS.find((p) => p.id === id)?.label ?? id ?? '在线推理'
}
