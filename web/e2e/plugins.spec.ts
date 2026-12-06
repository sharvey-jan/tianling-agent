import { test, expect } from '@playwright/test'

/** 冷启动（含 5.4MB WASM 下载与编译）给足时间 */
const BOOT_TIMEOUT = 90_000

/**
 * 沙箱 HTML 插件的桥接回归：
 * 插件脚本在解析期就调用 window.tianlingPlugin，验证桥已先于插件脚本注入（<head> 开头）。
 */
const HTML_MANIFEST = {
  id: 'user.e2ehtml',
  name: 'E2E HTML 插件',
  version: '1.0.0',
  description: '验证 iframe 桥与权限',
  permissions: ['storage', 'notify'],
  contributes: {
    navPages: [
      {
        id: 'main',
        title: 'E2E 插件页',
        icon: 'terminal',
        ui: {
          type: 'html',
          height: 240,
          html: `<!doctype html><html><head></head><body>
<h3 id="t">沙箱页面</h3>
<button id="b">notify</button>
<pre id="out"></pre>
<script>
window.tianlingPlugin.storage.set('k', 'v')
  .then(function () { return window.tianlingPlugin.storage.get('k') })
  .then(function (v) { document.getElementById('out').textContent = 'storage=' + v })
  .catch(function (e) { document.getElementById('out').textContent = 'err:' + e.message });
document.getElementById('b').onclick = function () {
  window.tianlingPlugin.notify({ message: 'iframe 桥生效' });
};
</script>
</body></html>`,
        },
      },
    ],
  },
}

test.describe('插件运行时', () => {
  test('沙箱 HTML 插件：解析期可用桥、storage 与 notify 生效', async ({ page }) => {
    await page.goto('/')

    // 直接写入 IndexedDB（与 store 相同的 kv / Uint8Array 格式），再刷新让启动加载
    await page.evaluate(async (manifest) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('tianling', 1)
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv')
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const entry = { manifest, enabled: true, installedAt: Date.now() }
      const data = new TextEncoder().encode(JSON.stringify([entry]))
      await new Promise<void>((resolve, reject) => {
        const t = db.transaction('kv', 'readwrite')
        t.objectStore('kv').put(data, 'plugins')
        t.oncomplete = () => resolve()
        t.onerror = () => reject(t.error)
      })
      db.close()
    }, HTML_MANIFEST)

    await page.reload()
    await expect(page.getByText('内核启动中')).toBeHidden({ timeout: BOOT_TIMEOUT })

    await page.locator('aside nav').getByRole('button', { name: 'E2E 插件页' }).click()
    const frame = page.frameLocator('iframe.plugin-frame')
    await expect(frame.locator('#t')).toHaveText('沙箱页面')
    // 解析期调用成功的证明：storage 往返拿到 v（桥注入顺序正确）
    await expect(frame.locator('#out')).toHaveText('storage=v', { timeout: 15_000 })

    await frame.locator('#b').click()
    await expect(page.getByText('iframe 桥生效')).toBeVisible()
  })
})
