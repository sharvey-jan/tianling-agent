#!/usr/bin/env bash
# 天灵 TianLing - 端侧智能体办公助手启动脚本 (macOS / Linux)
set -e
cd "$(dirname "$0")"

echo "============================================"
echo "  天灵 TianLing - 端侧智能体办公助手"
echo "============================================"

echo "[1/4] 检查环境..."
if ! command -v go >/dev/null 2>&1; then
    echo "[错误] 未检测到 Go，请安装 Go 1.22+ : https://go.dev/dl/"
    exit 1
fi
if ! command -v node >/dev/null 2>&1; then
    echo "[错误] 未检测到 Node.js，请安装 Node 18+ : https://nodejs.org/"
    exit 1
fi

echo "[2/4] 编译 Go WASM 智能体内核..."
mkdir -p web/public
(cd go && GOOS=js GOARCH=wasm go build -o ../web/public/main.wasm ./cmd/wasm)
GOROOT_DIR="$(go env GOROOT)"
if [ -f "$GOROOT_DIR/lib/wasm/wasm_exec.js" ]; then
    cp "$GOROOT_DIR/lib/wasm/wasm_exec.js" web/public/wasm_exec.js
elif [ -f "$GOROOT_DIR/misc/wasm/wasm_exec.js" ]; then
    cp "$GOROOT_DIR/misc/wasm/wasm_exec.js" web/public/wasm_exec.js
else
    echo "[错误] 未找到 wasm_exec.js，请确认 Go 安装完整"
    exit 1
fi
echo "    main.wasm 与 wasm_exec.js 已就绪"

echo "[3/4] 安装前端依赖..."
cd web
if [ ! -d node_modules ]; then
    npm install --no-audit --no-fund
fi

echo "[4/4] 启动开发服务器..."
echo "    浏览器访问: http://localhost:5173"
echo "    按 Ctrl+C 停止"
( sleep 2; open http://localhost:5173 2>/dev/null || xdg-open http://localhost:5173 2>/dev/null || true ) &
npm run dev
