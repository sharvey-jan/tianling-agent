import { test, expect } from '@playwright/test'

const BOOT_TIMEOUT = 60_000

test.describe('命令面板与用量统计', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    // 等内核就绪，避免启动中的全局状态干扰交互
    await expect(page.getByText('内核启动中')).toBeHidden({ timeout: BOOT_TIMEOUT })
  })

  test('Ctrl+K 打开命令面板，过滤命令后 Esc 关闭', async ({ page }) => {
    await page.keyboard.press('Control+k')

    const palette = page.getByRole('dialog', { name: '搜索与命令面板' })
    await expect(palette).toBeVisible()

    const input = palette.getByRole('textbox')
    await expect(input).toBeVisible()
    await expect(input).toBeFocused()

    // 无输入时展示快捷命令
    await expect(palette.getByRole('button', { name: /新建会话/ })).toBeVisible()

    // 输入过滤：只保留「打开设置」
    await input.fill('打开设置')
    await expect(palette.getByRole('button', { name: /打开设置/ })).toBeVisible()
    await expect(palette.getByRole('button', { name: /新建会话/ })).toHaveCount(0)

    await input.press('Escape')
    await expect(palette).toBeHidden()
  })

  test('点击侧栏「用量统计」打开仪表盘，Esc 关闭', async ({ page }) => {
    await page.locator('aside').getByRole('button', { name: /用量统计/ }).click()

    const dash = page.getByRole('dialog', { name: '用量统计' })
    await expect(dash).toBeVisible()
    await expect(dash.getByRole('heading', { name: '用量统计' })).toBeVisible()
    // 空态或统计内容二选一，确保弹窗主体已渲染
    await expect(dash.getByText(/暂无用量数据|tokens/).first()).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(dash).toBeHidden()
  })
})
