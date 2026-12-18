import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

/**
 * 会话工作目录与上下文自动压缩的前端状态测试：
 * 压缩记录如何改写后续轮次携带的历史、连续压缩时压缩点如何累加。
 * 内核与 IndexedDB 用替身：window.tianling.chat 按脚本返回结果。
 */
const { kernelChat } = vi.hoisted(() => ({ kernelChat: vi.fn() }))

vi.mock('../src/wasm/idb', () => ({
  kvGet: vi.fn(async () => null),
  kvSet: vi.fn(async () => {}),
}))

import { useChatStore } from '../src/stores/chat'

const route = { provider: 'cloud', model: 'm', reason: 'r' }

/** 让下一次内核对话返回指定结果 */
function nextReply(result: Record<string, unknown>) {
  kernelChat.mockImplementationOnce(async () => JSON.stringify(result))
}

/** 取出内核收到的用户输入为 text 的那次对话负载（记忆提取等旁路调用不计入） */
function payloadOf(text: string) {
  const call = kernelChat.mock.calls.find((c) => JSON.parse(c[0]).text === text)
  expect(call, `未找到输入为「${text}」的内核调用`).toBeTruthy()
  return JSON.parse(call![0])
}

beforeEach(() => {
  setActivePinia(createPinia())
  kernelChat.mockReset()
  kernelChat.mockImplementation(async () => JSON.stringify({ answer: '', route, hits: [] }))
  vi.stubGlobal('window', { tianling: { chat: kernelChat, stop: vi.fn() } })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
})

describe('会话工作目录', () => {
  it('按会话保存，传空串清除', () => {
    const chat = useChatStore()
    chat.createSession(false)
    chat.setWorkDir('  F:\\proj  ')
    expect(chat.active?.workDir).toBe('F:\\proj')
    chat.setWorkDir('')
    expect(chat.active?.workDir).toBeUndefined()
  })

  it('随对话请求发给内核', async () => {
    const chat = useChatStore()
    chat.createSession(false)
    chat.setWorkDir('F:\\proj')
    await chat.sendChat('你好')
    expect(payloadOf('你好').workDir).toBe('F:\\proj')
  })
})

describe('上下文自动压缩', () => {
  it('有压缩记录时只携带摘要与压缩点之后的消息；清空会话后记录失效', () => {
    const chat = useChatStore()
    chat.createSession(false)
    const s = chat.active!
    s.messages = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
      { role: 'user', content: 'u3' },
    ]
    expect(chat.history).toHaveLength(5)

    s.compaction = { folded: 3, summary: '【历史对话摘要】摘要' }
    expect(chat.history).toEqual([
      { role: 'user', content: '【历史对话摘要】摘要' },
      { role: 'assistant', content: 'a2' },
      { role: 'user', content: 'u3' },
    ])

    chat.clearActive()
    expect(chat.active?.compaction).toBeUndefined()
  })

  it('收到压缩记录后记住摘要，连续压缩时压缩点正确累加', async () => {
    const chat = useChatStore()
    chat.createSession(false)
    const s = chat.active!
    s.messages = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
    ]

    // 第一轮：内核折叠了前 3 条历史
    nextReply({
      answer: '回答1',
      route,
      hits: [],
      compacted: { before: 30000, after: 8000, folded: 3, summary: '【历史对话摘要】摘要一' },
    })
    await chat.sendChat('继续')
    expect(s.compaction).toEqual({ folded: 3, summary: '【历史对话摘要】摘要一' })
    expect(s.messages.at(-1)?.compacted).toEqual({ before: 30000, after: 8000 })
    expect(payloadOf('继续').history.map((m: { content: string }) => m.content)).toEqual(['u1', 'a1', 'u2', 'a2'])

    // 第二轮：只发送摘要一与压缩点之后的消息；内核再折叠 2 条（首条是摘要一本身）
    nextReply({
      answer: '回答2',
      route,
      hits: [],
      compacted: { before: 26000, after: 7000, folded: 2, summary: '【历史对话摘要】摘要二' },
    })
    await chat.sendChat('再来')
    expect(payloadOf('再来').history.map((m: { content: string }) => m.content)).toEqual([
      '【历史对话摘要】摘要一',
      'a2',
      '继续',
      '回答1',
    ])
    expect(s.compaction).toEqual({ folded: 4, summary: '【历史对话摘要】摘要二' })
    expect(chat.history.map((m) => m.content)).toEqual(['【历史对话摘要】摘要二', '继续', '回答1', '再来', '回答2'])
  })

  it('工具循环内的压缩（folded 为 0）不改写历史', async () => {
    const chat = useChatStore()
    chat.createSession(false)
    const s = chat.active!
    s.messages = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
    ]
    nextReply({
      answer: '回答',
      route,
      hits: [],
      compacted: { before: 40000, after: 12000, folded: 0, summary: '【历史对话摘要】工具过程' },
    })
    await chat.sendChat('继续')
    expect(s.compaction).toBeUndefined()
    expect(s.messages.at(-1)?.compacted).toEqual({ before: 40000, after: 12000 })
  })
})
