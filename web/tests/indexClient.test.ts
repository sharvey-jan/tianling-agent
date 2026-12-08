import { afterEach, describe, expect, it, vi } from 'vitest'
import { indexClient } from '../src/wasm/indexClient'

/** Node 环境没有 Worker：验证自动回退主内核，并保证写操作串行。 */
describe('索引客户端回退与串行', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  it('Worker 不可用时调用主内核 ingestText', async () => {
    const ingestText = vi.fn(async () => '{"id":"d1"}')
    ;(globalThis as { window?: unknown }).window = { tianling: { ingestText } }

    const out = await indexClient.ingestText('a.txt', 'hello')
    expect(out).toBe('{"id":"d1"}')
    expect(ingestText).toHaveBeenCalledWith('a.txt', 'hello')
  })

  it('并发调用按顺序串行执行', async () => {
    let running = 0
    let maxRunning = 0
    const ingestText = vi.fn(async (name: string) => {
      running++
      maxRunning = Math.max(maxRunning, running)
      await new Promise((r) => setTimeout(r, 5))
      running--
      return JSON.stringify({ id: name })
    })
    ;(globalThis as { window?: unknown }).window = { tianling: { ingestText } }

    const results = await Promise.all([
      indexClient.ingestText('a', '1'),
      indexClient.ingestText('b', '2'),
      indexClient.ingestText('c', '3'),
    ])
    expect(results).toEqual(['{"id":"a"}', '{"id":"b"}', '{"id":"c"}'])
    expect(maxRunning).toBe(1)
  })

  it('删除走异步主内核接口', async () => {
    const ragDelete = vi.fn(() => true)
    ;(globalThis as { window?: unknown }).window = { tianling: { ragDelete } }

    await expect(indexClient.deleteDoc('doc-1')).resolves.toBe(true)
    expect(ragDelete).toHaveBeenCalledWith('doc-1')
  })
})
