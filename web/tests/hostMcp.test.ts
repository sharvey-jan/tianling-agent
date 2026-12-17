import { describe, expect, it } from 'vitest'
import {
  ADB_MCP_NAME,
  ADB_MCP_URL,
  DESKTOP_MCP_NAME,
  DESKTOP_MCP_URL,
  hasAdbMcp,
  hasDesktopMcp,
  mergeDesktopMcp,
} from '../src/utils/hostMcp'

describe('mergeDesktopMcp', () => {
  it('开启本机能力时合并 ADB 与 Windows 桌面 MCP', () => {
    const raw = JSON.stringify([{ name: 'custom', url: 'https://example.com/mcp' }])
    const merged = JSON.parse(mergeDesktopMcp(raw, true, true)) as { name: string; url: string }[]
    expect(merged.some((s) => s.url === 'https://example.com/mcp')).toBe(true)
    expect(merged.some((s) => s.url === ADB_MCP_URL && s.name === ADB_MCP_NAME)).toBe(true)
    expect(merged.some((s) => s.url === DESKTOP_MCP_URL && s.name === DESKTOP_MCP_NAME)).toBe(true)
  })

  it('非 Windows 桌面只合并 ADB MCP，不加入 Windows 桌面操作', () => {
    const merged = JSON.parse(mergeDesktopMcp('', true, false)) as { name: string; url: string }[]
    expect(merged).toHaveLength(1)
    expect(merged[0].url).toBe(ADB_MCP_URL)
    expect(hasAdbMcp(JSON.stringify(merged))).toBe(true)
    expect(hasDesktopMcp(JSON.stringify(merged))).toBe(false)
  })

  it('关闭时移除内置 MCP 且保留用户配置', () => {
    const raw = JSON.stringify([
      { name: 'custom', url: 'https://example.com/mcp' },
      { name: ADB_MCP_NAME, url: ADB_MCP_URL },
      { name: DESKTOP_MCP_NAME, url: DESKTOP_MCP_URL },
    ])
    const merged = JSON.parse(mergeDesktopMcp(raw, false, true)) as { name: string; url: string }[]
    expect(merged).toEqual([{ name: 'custom', url: 'https://example.com/mcp' }])
    expect(hasAdbMcp(JSON.stringify(merged))).toBe(false)
  })

  it('重复合并不会产生重复内置条目', () => {
    const once = mergeDesktopMcp('', true, true)
    const twice = mergeDesktopMcp(once, true, true)
    expect(twice).toBe(once)
    const merged = JSON.parse(twice) as { url: string }[]
    expect(merged.filter((s) => s.url === ADB_MCP_URL)).toHaveLength(1)
    expect(merged.filter((s) => s.url === DESKTOP_MCP_URL)).toHaveLength(1)
  })
})
