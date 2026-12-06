/** 内置桌面操作 MCP 的固定标识（由 Electron 主进程的 mcp-bridge 提供）。 */
export const DESKTOP_MCP_NAME = 'Windows 桌面操作'
export const DESKTOP_MCP_URL = '/api/host-mcp'

interface McpEntryLike {
  name?: string
  url?: string
  [key: string]: unknown
}

function parse(raw: string): McpEntryLike[] {
  try {
    const data = JSON.parse(raw || '[]')
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

/** 当前 MCP 配置里是否已有内置桌面操作服务。 */
export function hasDesktopMcp(raw: string): boolean {
  return parse(raw).some((s) => s && s.url === DESKTOP_MCP_URL)
}

/**
 * 按本机能力开关增删内置桌面操作 MCP，保留用户其他配置。
 * enabled=false 时只移除内置条目。
 */
export function mergeDesktopMcp(raw: string, enabled: boolean): string {
  const list = parse(raw).filter((s) => s && s.url !== DESKTOP_MCP_URL)
  if (enabled) list.push({ name: DESKTOP_MCP_NAME, url: DESKTOP_MCP_URL })
  return JSON.stringify(list)
}
