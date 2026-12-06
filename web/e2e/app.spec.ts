import { test, expect } from '@playwright/test'

/** 首页挂载后内核在后台异步启动，冷启动（含 5.4MB WASM 下载与编译）给足时间 */
const BOOT_TIMEOUT = 60_000

test.describe('应用外壳与主导航', () => {
  test('页面加载、WASM 内核就绪并切换导航页', async ({ page }) => {
    await page.goto('/')

    // 标题与品牌
    await expect(page).toHaveTitle(/天灵/)

    // 侧栏底部状态：启动中徽标消失即说明内核 API 已注册
    await expect(page.getByText('内核启动中')).toBeHidden({ timeout: BOOT_TIMEOUT })
    await expect(page.getByText('内核加载失败')).toHaveCount(0)

    // 五个导航 tab 均可见
    const nav = page.locator('aside nav')
    const chatTab = nav.getByRole('button', { name: '对话', exact: true })
    const filesTab = nav.getByRole('button', { name: '文件', exact: true })
    const kbTab = nav.getByRole('button', { name: '知识库', exact: true })
    const skillsTab = nav.getByRole('button', { name: '技能', exact: true })
    const mcpTab = nav.getByRole('button', { name: 'MCP', exact: true })

    await expect(chatTab).toBeVisible()
    await expect(filesTab).toBeVisible()
    await expect(kbTab).toBeVisible()
    await expect(skillsTab).toBeVisible()
    await expect(mcpTab).toBeVisible()
    expect(await nav.getByRole('button').count()).toBeGreaterThanOrEqual(5)

    // 默认停在对话页
    await expect(page.getByRole('tablist', { name: '模式切换' })).toBeVisible()

    await filesTab.click()
    await expect(page.getByRole('heading', { name: '沙箱文件' })).toBeVisible()

    await kbTab.click()
    await expect(page.getByRole('heading', { name: '本地知识库' })).toBeVisible()

    await skillsTab.click()
    await expect(page.getByRole('heading', { name: '技能市场' })).toBeVisible()

    await mcpTab.click()
    await expect(page.getByRole('heading', { name: 'MCP 服务' })).toBeVisible()

    // 切回对话，输入区重新可见
    await chatTab.click()
    await expect(page.getByRole('tablist', { name: '模式切换' })).toBeVisible()
    await expect(page.getByPlaceholder(/输入指令|描述一个完整任务/)).toBeVisible()
  })
})
