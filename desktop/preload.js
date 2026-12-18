/**
 * 沙箱渲染进程与本机能力主进程之间的最小桥。
 * 只暴露受限方法，不暴露 ipcRenderer / require / Node 能力。
 */
const { contextBridge, ipcRenderer } = require('electron')

const approvalListeners = new Set()
ipcRenderer.on('host:approval', (_event, request) => {
  for (const listener of approvalListeners) {
    try {
      listener(request)
    } catch {
      // 单个监听器异常不影响其他监听器
    }
  }
})

const updateListeners = new Set()
ipcRenderer.on('update:status', (_event, state) => {
  for (const listener of updateListeners) {
    try {
      listener(state)
    } catch {
      // 忽略单个监听器异常
    }
  }
})

contextBridge.exposeInMainWorld('__tlUpdate', {
  available: true,
  version: () => ipcRenderer.invoke('update:version'),
  state: () => ipcRenderer.invoke('update:state'),
  check: () => ipcRenderer.invoke('update:check'),
  install: () => ipcRenderer.invoke('update:install'),
  onStatus: (callback) => {
    if (typeof callback !== 'function') return () => {}
    updateListeners.add(callback)
    return () => updateListeners.delete(callback)
  },
})

contextBridge.exposeInMainWorld('__tlHost', {
  available: true,
  platform: process.platform,
  mode: () => ipcRenderer.invoke('host:mode:get'),
  setMode: (mode) => ipcRenderer.invoke('host:mode:set', mode),
  run: (op, args) => ipcRenderer.invoke('host:run', op, args),
  /** 原生目录选择框：供对话页指定当前会话的项目目录 */
  pickDir: () => ipcRenderer.invoke('host:pick-dir'),
  resetSession: () => ipcRenderer.invoke('host:reset-session'),
  onApproval: (callback) => {
    if (typeof callback !== 'function') return () => {}
    approvalListeners.add(callback)
    return () => approvalListeners.delete(callback)
  },
  replyApproval: (id, choice) => ipcRenderer.send('host:approval:reply', id, choice),
})

// 插件专属能力：专属目录文件读写、主进程网络请求、目录选择框（校验全部在主进程执行）
contextBridge.exposeInMainWorld('__tlPlugin', {
  available: true,
  platform: process.platform,
  fs: (pluginId, op, args) => ipcRenderer.invoke('plugin:fs', pluginId, op, args),
  net: (pluginId, args) => ipcRenderer.invoke('plugin:net', pluginId, args),
  pickDir: () => ipcRenderer.invoke('plugin:pick-dir'),
})
