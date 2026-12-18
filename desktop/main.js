/**
 * 天灵桌面客户端主进程：
 * 1. 在 127.0.0.1 启动本地静态服务 + /api 同源代理（见 server.js）
 * 2. 用 BrowserWindow 加载该地址，渲染层保持与浏览器版完全一致的运行环境
 *
 * 端口固定：IndexedDB（会话 / 知识库 / 配置 / API Key）按 origin 隔离，
 * 端口变化会导致旧数据“看不见”，因此除环境变量显式覆盖外不要改动。
 */
const { app, BrowserWindow, Menu, dialog, shell } = require('electron')
const fs = require('fs')
const path = require('path')
const { startServer } = require('./server')
const { initHost } = require('./host')
const { initPluginHost } = require('./plugin-host')
const { startMcpBridge, stopMcpBridge } = require('./mcp-bridge')
const { startAdbMcpBridge, stopAdbMcpBridge } = require('./adb-mcp')
const { initUpdater } = require('./updater')

process.on('uncaughtException', (err) => console.error('[tianling] uncaughtException：', err))
process.on('unhandledRejection', (err) => console.error('[tianling] unhandledRejection：', err))

const PORT = Number(process.env.TIANLING_PORT) || 17391
const ORIGIN = `http://127.0.0.1:${PORT}`

let mainWindow = null
let localServer = null

// 固定 userData 目录，避免中文产品名或升级导致数据目录漂移
app.setPath('userData', path.join(app.getPath('appData'), 'TianLing'))
app.setAppUserModelId('com.tianling.desktop')

function webRoot() {
  if (process.env.TIANLING_WEB_ROOT) return path.resolve(process.env.TIANLING_WEB_ROOT)
  // 打包后资源在 resources/web；开发运行（electron .）用 desktop/web-dist。
  // 不用 app.isPackaged 判定：直接启动 electron.exe 时它在部分版本下也返回 true。
  const packaged = path.join(process.resourcesPath, 'web')
  if (fs.existsSync(path.join(packaged, 'index.html'))) return packaged
  return path.join(__dirname, 'web-dist')
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: '天灵 · 端侧智能体办公助手',
    backgroundColor: '#f6f6f7',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // 窗口最小化 / 隐藏时定时器照常触发，保证插件后台任务继续执行
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // 外部链接交给系统浏览器，应用窗口本身不做站外导航
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${ORIGIN}/`)) return
    event.preventDefault()
    if (/^https?:/i.test(url)) shell.openExternal(url)
  })

  mainWindow.loadURL(`${ORIGIN}/`)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    initHost()
    initPluginHost()
    initUpdater()
    try {
      localServer = await startServer({ port: PORT, webRoot: webRoot() })
      console.log(`[tianling] 本地服务已启动：${ORIGIN}（${webRoot()}）`)
    } catch (e) {
      console.error('[tianling] 本地服务启动失败：', e)
      const hint =
        e && e.code === 'EADDRINUSE'
          ? `端口 ${PORT} 已被占用，请关闭占用该端口的程序后重试。`
          : String((e && e.message) || e)
      dialog.showErrorBox('天灵启动失败', `本地服务启动失败：${hint}`)
      app.quit()
      return
    }
    // 桌面操作 MCP 桥按需启动；失败不阻断应用（设置页可提示不可用）
    try {
      await startMcpBridge()
    } catch (e) {
      console.error('[tianling] 桌面操作 MCP 启动失败：', e)
    }
    // Android 模拟器 ADB MCP 桥：全平台可用（依赖本机 adb）
    try {
      await startAdbMcpBridge()
    } catch (e) {
      console.error('[tianling] ADB MCP 启动失败：', e)
    }
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (localServer) {
      localServer.close()
      localServer = null
    }
    stopMcpBridge()
    stopAdbMcpBridge()
    app.quit()
  })

  app.on('before-quit', () => {
    if (localServer) {
      localServer.close()
      localServer = null
    }
    stopMcpBridge()
    stopAdbMcpBridge()
  })
}
