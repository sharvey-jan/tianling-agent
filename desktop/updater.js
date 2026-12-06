/**
 * 在线更新（GitHub Releases）：
 * - electron-builder 的 publish 配置指向 sharvey-jan/tianling-agent
 * - 启动后延迟自动检查并下载；下载完成后由设置页引导重启安装
 * - 开发模式（未打包）不检查，直接返回 dev 状态
 *
 * 渲染进程通过 preload 的 window.__tlUpdate 订阅状态；主进程保存最近一次状态，
 * 窗口重建后可通过 update:state 立即获取。
 */
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('fs')
const path = require('path')
const { autoUpdater } = require('electron-updater')

let state = { status: 'idle', currentVersion: '' }
let initialized = false

function broadcast() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:status', state)
  }
}

function patch(next) {
  state = { ...state, ...next }
  broadcast()
  return state
}

/** 把 electron-updater 的原始错误归类为可展示的中文状态。 */
function classifyError(e) {
  const text = String((e && e.message) || e || '未知错误')
  if (/No published versions/i.test(text)) return { status: 'none', message: '暂无已发布的更新' }
  if (/404|latest\.yml/i.test(text)) return { status: 'none', message: '未找到可用的更新（发布页尚无 latest.yml）' }
  if (/net|ENOTFOUND|ETIMEDOUT|ECONN/i.test(text)) {
    return { status: 'error', message: '网络不可用，暂时无法检查更新' }
  }
  return { status: 'error', message: text }
}

/** 只有打包产物且带有 app-update.yml 时才允许检查更新。 */
function updateConfigured() {
  if (!app.isPackaged) return false
  try {
    return fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))
  } catch {
    return false
  }
}

function devState(auto) {
  return patch({
    status: 'dev',
    message: '开发模式或未配置更新源，不检查更新',
    percent: 0,
    auto: !!auto,
  })
}

function check(auto) {
  if (!updateConfigured()) return Promise.resolve(devState(auto))
  if (state.status === 'checking' || state.status === 'downloading') return Promise.resolve(state)
  patch({ status: 'checking', message: '', percent: 0, auto: !!auto })
  return autoUpdater
    .checkForUpdates()
    .then(() => state)
    .catch((e) => {
      const info = classifyError(e)
      return patch({ status: info.status, message: info.message })
    })
}

function initUpdater() {
  if (initialized) return
  initialized = true
  state = { status: 'idle', currentVersion: app.getVersion() }

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowPrerelease = false

  autoUpdater.on('checking-for-update', () => patch({ status: 'checking', message: '' }))
  autoUpdater.on('update-available', (info) =>
    patch({ status: 'available', newVersion: info && info.version, message: '', percent: 0 }),
  )
  autoUpdater.on('update-not-available', () => patch({ status: 'none', message: '', percent: 0 }))
  autoUpdater.on('download-progress', (p) =>
    patch({ status: 'downloading', percent: Math.min(100, Math.max(0, Math.round(p.percent || 0))), message: '' }),
  )
  autoUpdater.on('update-downloaded', (info) =>
    patch({ status: 'downloaded', newVersion: info && info.version, percent: 100, message: '' }),
  )
  autoUpdater.on('error', (e) => {
    // 自动检查失败保持静默，只在设置页展示
    const info = classifyError(e)
    patch({ status: info.status, message: info.message })
  })

  ipcMain.handle('update:version', () => app.getVersion())
  ipcMain.handle('update:state', () => state)
  ipcMain.handle('update:check', () => check(false))
  ipcMain.handle('update:install', () => {
    if (state.status !== 'downloaded') return false
    setImmediate(() => {
      try {
        autoUpdater.quitAndInstall(false, true)
      } catch (e) {
        console.error('[tianling-update] 安装失败：', e)
      }
    })
    return true
  })

  if (!updateConfigured()) {
    state = { ...state, status: 'dev', message: '开发模式或未配置更新源，不检查更新' }
    return
  }
  // 启动后稍晚再检查，避免影响首屏
  setTimeout(() => {
    void check(true)
  }, 10000)
}

module.exports = { initUpdater }
