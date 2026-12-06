/** 探测本机 Ollama 是否可用：返回已安装的模型名列表；不可用或超时会抛错。 */
export async function probeOllama(base: string, timeoutMs = 2500): Promise<string[]> {
  const url = `${base.trim().replace(/\/$/, '')}/api/tags`
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as { models?: { name?: string }[] }
    return Array.isArray(data?.models)
      ? data.models.map((m) => m?.name ?? '').filter((x): x is string => !!x)
      : []
  } finally {
    window.clearTimeout(timer)
  }
}
