/**
 * 兜底安装 Electron 运行时：个别环境下 npm install 不会执行 electron 自带的
 * 二进制下载脚本，导致 `npm start` 找不到 electron.exe。这里检测缺失时补装，
 * 并显式指向可用镜像，避免受用户级 .npmrc 里失效镜像影响。
 */
const fs = require('fs')

const MIRROR = 'https://npmmirror.com/mirrors/electron/'

function installed() {
  try {
    const electronPath = require('electron')
    return typeof electronPath === 'string' && fs.existsSync(electronPath)
  } catch {
    return false
  }
}

if (installed()) {
  process.exit(0)
}

// GitHub Actions 使用官方源；本地使用国内镜像
if (!process.env.GITHUB_ACTIONS) {
  process.env.npm_config_electron_mirror = MIRROR
  process.env.ELECTRON_MIRROR = MIRROR
}
require('electron/install.js')
