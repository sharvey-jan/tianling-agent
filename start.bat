@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
title 天灵 - 智能体办公助手
cd /d "%~dp0"

echo ============================================
echo   天灵 TianLing - 端侧智能体办公助手
echo ============================================

echo [1/4] 检查环境...
where go >nul 2>nul
if errorlevel 1 (
    echo [错误] 未检测到 Go，请安装 Go 1.22+ : https://go.dev/dl/
    pause & exit /b 1
)
where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 未检测到 Node.js，请安装 Node 18+ : https://nodejs.org/
    pause & exit /b 1
)

echo [2/4] 编译 Go WASM 智能体内核...
if not exist web\public mkdir web\public
pushd go
set "GOOS=js"
set "GOARCH=wasm"
go build -o ..\web\public\main.wasm .\cmd\wasm
if errorlevel 1 (
    set "GOOS="
    set "GOARCH="
    popd
    echo [错误] WASM 编译失败，请检查 Go 环境
    pause & exit /b 1
)
set "GOOS="
set "GOARCH="
set "GOROOT_DIR="
for /f "delims=" %%i in ('go env GOROOT') do set "GOROOT_DIR=%%i"
popd

if exist "%GOROOT_DIR%\lib\wasm\wasm_exec.js" (
    copy /y "%GOROOT_DIR%\lib\wasm\wasm_exec.js" web\public\wasm_exec.js >nul
) else if exist "%GOROOT_DIR%\misc\wasm\wasm_exec.js" (
    copy /y "%GOROOT_DIR%\misc\wasm\wasm_exec.js" web\public\wasm_exec.js >nul
) else (
    echo [错误] 未找到 wasm_exec.js，请确认 Go 安装完整
    pause & exit /b 1
)
echo     main.wasm 与 wasm_exec.js 已就绪

echo [3/4] 安装前端依赖...
cd web
if not exist node_modules (
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo [错误] 依赖安装失败，请检查网络或 npm 配置
        pause & exit /b 1
    )
)

echo [4/4] 启动开发服务器...
echo     浏览器访问: http://localhost:5173
echo     按 Ctrl+C 停止
start "" http://localhost:5173
call npm run dev
