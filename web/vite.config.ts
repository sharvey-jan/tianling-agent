import { defineConfig, configDefaults } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// 开发与预览均通过同源代理转发推理请求，规避浏览器 CORS 限制：
//   /api/ollama   → 本地 Ollama (http://localhost:11434)
//   /api/deepseek → DeepSeek API (https://api.deepseek.com)
//   /api/search   → 必应搜索 (https://cn.bing.com)，供网络搜索工具抓取
const proxy = {
  '/api/ollama': {
    target: 'http://localhost:11434',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/ollama/, ''),
  },
  '/api/deepseek': {
    target: 'https://api.deepseek.com',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/deepseek/, ''),
  },
  '/api/search': {
    target: 'https://cn.bing.com',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/search/, ''),
  },
  // 多厂家在线推理代理（前端统一走同源路径，规避 CORS）
  '/api/openai': {
    target: 'https://api.openai.com',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/openai/, ''),
  },
  '/api/claude': {
    target: 'https://api.anthropic.com',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/claude/, ''),
  },
  '/api/qwen': {
    target: 'https://dashscope.aliyuncs.com/compatible-mode',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/qwen/, ''),
  },
  '/api/glm': {
    target: 'https://open.bigmodel.cn/api/paas/v4',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/glm\/v1/, ''),
  },
  '/api/moonshot': {
    target: 'https://api.moonshot.cn',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/moonshot/, ''),
  },
  '/api/minimax': {
    target: 'https://api.minimax.chat',
    changeOrigin: true,
    rewrite: (p: string) =>
      p.replace(/^\/api\/minimax/, '').replace('/v1/chat/completions', '/v1/text/chatcompletion_v2'),
  },
  '/api/mimo': {
    target: 'https://api.xiaomimimo.com',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/mimo/, ''),
  },
}

export default defineConfig({
  plugins: [vue()],
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        // highlight.js 通过动态 import 按需加载，统一归入独立 chunk（不进首屏 bundle）
        manualChunks: (id) => {
          if (id.includes('highlight.js')) return 'hljs'
        },
      },
    },
  },
  server: { proxy, port: 5173 },
  preview: { proxy, port: 4173 },
  // e2e 由 Playwright 运行，避免 vitest 误收集 e2e/*.spec.ts
  test: { exclude: [...configDefaults.exclude, 'e2e/**'] },
})
