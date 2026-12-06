import { test, expect } from '@playwright/test'

const BOOT_TIMEOUT = 60_000

test.describe('设置弹窗', () => {
  test('打开设置，切到「数据与备份」「长期记忆」后关闭', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByText('内核启动中')).toBeHidden({ timeout: BOOT_TIMEOUT })

    await page.locator('aside').getByRole('button', { name: /设置/ }).click()

    const dialog = page.getByRole('dialog', { name: '设置', exact: true })
    await expect(dialog).toBeVisible()

    // 左侧导航含「数据与备份」
    await dialog.getByRole('button', { name: '数据与备份', exact: true }).click()
    await expect(dialog.getByRole('heading', { name: '数据与备份' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '导出备份', exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '导入备份', exact: true })).toBeVisible()

    // 「长期记忆」分组可见
    await dialog.getByRole('button', { name: '长期记忆', exact: true }).click()
    await expect(dialog.getByRole('heading', { name: '长期记忆' })).toBeVisible()

    // 关闭弹窗
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(dialog).toBeHidden()
  })
})
