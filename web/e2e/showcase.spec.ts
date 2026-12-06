import { test, expect, type Page } from '@playwright/test'
import path from 'node:path'

/** 演示截图输出目录（工作区，便于查看效果） */
const SHOT_DIR = path.resolve(process.cwd(), 'demo-screenshots')

const SESSION = {
  sessions: [
    {
      id: 'demo-session',
      title: '插件效果演示',
      createdAt: new Date().toISOString(),
      messages: [
        {
          role: 'user',
          content: '帮我总结本周工作：完成登录模块、修复 3 个 bug、下周做权限系统。',
        },
        {
          role: 'assistant',
          content:
            '本周完成登录模块开发并修复 3 个缺陷，登录链路已可端到端使用；下周进入权限系统设计，计划先落 RBAC 数据模型再接入接口。',
        },
      ],
    },
  ],
  activeId: 'demo-session',
}

async function seedSessions(page: Page) {
  await page.evaluate(async (data) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('tianling', 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const bytes = new TextEncoder().encode(JSON.stringify(data))
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction('kv', 'readwrite')
      t.objectStore('kv').put(bytes, 'sessions')
      t.oncomplete = () => resolve()
      t.onerror = () => reject(t.error)
    })
    db.close()
  }, SESSION)
}

/** 在插件管理页把内置模板逐个安装（按钮文案「＋ 添加并启用」） */
async function installAllBuiltins(page: Page) {
  await page.locator('aside nav').getByRole('button', { name: '插件开发', exact: true }).click()
  await page.getByRole('button', { name: '插件管理' }).click()
  for (let i = 0; i < 12; i++) {
    const btn = page.getByRole('button', { name: '＋ 添加并启用' }).first()
    if ((await btn.count()) === 0) break
    await btn.click()
    await page.waitForTimeout(120)
  }
  await expect(page.getByText(/个插件 · .* 个已启用/)).toBeVisible()
}

async function dragWindow(page: Page, title: string, dx: number, dy: number) {
  const head = page
    .locator('.pf-win')
    .filter({ has: page.locator('.pf-title', { hasText: title }) })
    .locator('.pf-head')
    .first()
  const box = await head.boundingBox()
  if (!box) return
  const x = box.x + box.width / 2
  const y = box.y + 12
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 14 })
  await page.mouse.up()
  await page.waitForTimeout(120)
}

test.describe('插件效果演示', () => {
  test('内置示例插件安装与效果截图', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await seedSessions(page)
    await page.reload()
    await expect(page.getByText('内核启动中')).toBeHidden({ timeout: 90_000 })

    await installAllBuiltins(page)
    await page.screenshot({ path: path.join(SHOT_DIR, '01-plugin-manager.png') })

    // 回到对话页：应看到 3 个悬浮窗、输入区「周报模板」、消息操作「提炼要点」
    await page.locator('aside nav').getByRole('button', { name: '对话', exact: true }).click()
    await page.waitForTimeout(300)
    await expect(page.locator('.pf-win')).toHaveCount(3)
    await expect(page.getByRole('button', { name: '周报模板' })).toBeVisible()
    await expect(page.getByRole('button', { name: '提炼要点' })).toBeVisible()

    // 错开悬浮窗，避免互相遮挡
    await dragWindow(page, '番茄钟', 620, 20)
    await dragWindow(page, '知识库速查', 900, 30)
    await page.waitForTimeout(200)

    // 番茄钟开始计时，展示运行态（HTML 型插件在 iframe 内）
    const pomoFrame = page.locator('.pf-win').filter({ hasText: '番茄钟' }).frameLocator('iframe')
    await pomoFrame.getByRole('button', { name: '开始专注' }).click()
    await page.waitForTimeout(1200)
    await page.screenshot({ path: path.join(SHOT_DIR, '02-chat-floating.png') })

    // 知识库速查：先灌入一篇文档，再检索，验证 kb:search 桥
    await page.evaluate(async () => {
      const t = (window as unknown as { tianling: { ingestText: (n: string, c: string) => Promise<string> } }).tianling
      await t.ingestText(
        '青鸾引擎介绍.txt',
        '青鸾引擎是一个高性能游戏引擎，专注于实时物理模拟与智能 AI 行为系统。\n它支持场景编辑、资源管理与脚本扩展。\n青鸾引擎计划在下一个版本引入分布式渲染与跨平台打包。',
      )
    })
    const kbWin = page.locator('.pf-win').filter({ hasText: '知识库速查' })
    const kbFrame = kbWin.frameLocator('iframe')
    await kbFrame.locator('#q').fill('青鸾引擎')
    await kbFrame.locator('#go').click()
    await page.waitForTimeout(2500)
    const kbText = await kbFrame.locator('#list').innerText()
    console.log('[demo] 知识库速查结果：', kbText.slice(0, 300))
    await kbWin.screenshot({ path: path.join(SHOT_DIR, '03-kb-quick.png') })
    expect(kbText).not.toContain('检索中')

    // 收起悬浮窗，避免遮住后续页面内容
    for (let i = 0; i < 6; i++) {
      const btn = page.locator('.pf-btn[title^="关闭"]').first()
      if ((await btn.count()) === 0) break
      await btn.click()
      await page.waitForTimeout(100)
    }
    await page.waitForTimeout(200)

    // MCP 面板（侧栏插件页）
    await page.locator('aside nav').getByRole('button', { name: 'MCP 面板', exact: true }).click()
    await expect(page.locator('.plugin-frame').first()).toBeVisible()
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOT_DIR, '04-mcp-panel.png') })

    // 沉浸阅读：点击「宽屏阅读」，侧栏变窄、内容列变宽
    await page.locator('aside nav').getByRole('button', { name: '沉浸阅读', exact: true }).click()
    await page.getByRole('button', { name: '宽屏阅读' }).click()
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOT_DIR, '05-reading-mode.png') })
    await page.getByRole('button', { name: '恢复默认' }).click()
  })
})
