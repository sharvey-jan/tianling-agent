import { defineConfig } from '@playwright/test'

const PORT = 5199
const CI = !!process.env.CI

// e2e 只覆盖不触发真实 LLM 的 UI 路径：
// 独立 dev server（不占用日常 5173），single worker，避免同时拉起多个内核实例。
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  // CI 上不允许 test.only 混入主干
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  // WASM 内核约 5.4MB，冷启动 + 首次编译可能较慢
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: 'on-first-retry',
    screenshot: 'on-first-retry',
  },
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !CI,
    timeout: 120_000,
  },
})
