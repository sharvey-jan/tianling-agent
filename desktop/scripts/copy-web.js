/**
 * 把 web/dist 复制到 desktop/web-dist，供开发运行与 electron-builder 打包使用。
 */
const fs = require('fs')
const path = require('path')

const desktopDir = path.resolve(__dirname, '..')
const source = path.resolve(desktopDir, '..', 'web', 'dist')
const target = path.resolve(desktopDir, 'web-dist')

if (!fs.existsSync(path.join(source, 'index.html'))) {
  throw new Error(`前端产物不存在：${source}（请先构建 web）`)
}

fs.rmSync(target, { recursive: true, force: true })
fs.cpSync(source, target, { recursive: true })
console.log(`[web] 已复制 ${source} → ${target}`)
