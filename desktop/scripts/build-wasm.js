/**
 * 编译 Go 智能体内核为 WASM，并同步当前 Go 版本对应的 wasm_exec.js。
 * 输出到 web/public/，随后由 vite build 复制进 dist。
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const desktopDir = path.resolve(__dirname, '..')
const goDir = path.resolve(desktopDir, '..', 'go')
const publicDir = path.resolve(desktopDir, '..', 'web', 'public')

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...options })
}

fs.mkdirSync(publicDir, { recursive: true })

console.log('[wasm] go build (GOOS=js GOARCH=wasm) ...')
execFileSync('go', ['build', '-o', path.join(publicDir, 'main.wasm'), './cmd/wasm'], {
  cwd: goDir,
  stdio: 'inherit',
  env: { ...process.env, GOOS: 'js', GOARCH: 'wasm' },
})

const goroot = run('go', ['env', 'GOROOT']).trim()
const candidates = [
  path.join(goroot, 'lib', 'wasm', 'wasm_exec.js'),
  path.join(goroot, 'misc', 'wasm', 'wasm_exec.js'),
]
const source = candidates.find((p) => fs.existsSync(p))
if (!source) {
  throw new Error(`未找到 wasm_exec.js，请检查 Go 安装：${goroot}`)
}
fs.copyFileSync(source, path.join(publicDir, 'wasm_exec.js'))
console.log(`[wasm] 完成：main.wasm + wasm_exec.js（${source}）`)
