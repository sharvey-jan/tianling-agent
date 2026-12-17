/** 内置桌面 MCP 的固定标识：由 Electron 主进程的 mcp-bridge / adb-mcp 提供。 */
export const DESKTOP_MCP_NAME = 'Windows 桌面操作'
export const DESKTOP_MCP_URL = '/api/host-mcp'
export const ADB_MCP_NAME = 'Android ADB'
export const ADB_MCP_URL = '/api/adb-mcp'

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

/** 当前 MCP 配置里是否已有内置 ADB 模拟器服务。 */
export function hasAdbMcp(raw: string): boolean {
  return parse(raw).some((s) => s && s.url === ADB_MCP_URL)
}

/**
 * 按本机能力开关增删内置 MCP（ADB 模拟器 + Windows 桌面操作），保留用户其他配置。
 * enabled=false 时只移除内置条目；windowsDesktop 控制是否包含 Windows 桌面操作。
 */
export function mergeDesktopMcp(raw: string, enabled: boolean, windowsDesktop = true): string {
  const list = parse(raw).filter((s) => s && s.url !== DESKTOP_MCP_URL && s.url !== ADB_MCP_URL)
  if (enabled) {
    list.push({ name: ADB_MCP_NAME, url: ADB_MCP_URL })
    if (windowsDesktop) list.push({ name: DESKTOP_MCP_NAME, url: DESKTOP_MCP_URL })
  }
  return JSON.stringify(list)
}
