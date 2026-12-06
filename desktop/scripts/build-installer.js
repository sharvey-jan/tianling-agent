/**
 * electron-builder 启动器：直接以 node 子进程运行 CLI，绕过 npm 对 .npmrc 的注入。
 *
 * 背景：用户级 .npmrc 里可能残留已失效的 ELECTRON_MIRROR（如旧淘宝源），
 * npm 会把配置注入成 npm_config_electron_mirror 环境变量，且优先级高于
 * electronDownload.mirror 配置，导致构建时下载 404。这里统一清理并指向可用镜像。
 */
const { spawnSync } = require('child_process')
const path = require('path')

const desktopDir = path.resolve(__dirname, '..')
const env = { ...process.env }

// 清理 npm 从用户级 .npmrc 注入的镜像配置（旧淘宝源会 404）
for (const key of Object.keys(env)) {
  if (/^npm_config_electron_/i.test(key)) delete env[key]
}

// GitHub Actions 直连官方源；本地构建使用国内镜像（可用 TIANLING_ELECTRON_MIRROR=default 关闭）
const useMirror = !process.env.GITHUB_ACTIONS && process.env.TIANLING_ELECTRON_MIRROR !== 'default'
if (useMirror) {
  env.npm_config_electron_mirror = 'https://npmmirror.com/mirrors/electron/'
  env.ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
  env.ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
}

const cli = require.resolve('electron-builder/cli.js')
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: desktopDir,
  env,
  stdio: 'inherit',
})
if (result.error) throw result.error
process.exit(result.status === null ? 1 : result.status)
