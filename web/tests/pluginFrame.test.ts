import { describe, expect, it } from 'vitest'
import { injectBridge } from '../src/plugins/frame'

const BRIDGE = '<script>window.tianlingPlugin = {};</script>'

describe('injectBridge', () => {
  it('优先注入 <head> 开头，位于插件脚本之前', () => {
    const html = '<!doctype html><html><head><script>plugin()</script></head><body>x</body></html>'
    const out = injectBridge(html, BRIDGE)
    expect(out.indexOf(BRIDGE)).toBeGreaterThan(out.indexOf('<head>'))
    expect(out.indexOf(BRIDGE)).toBeLessThan(out.indexOf('plugin()'))
  })

  it('没有 head 时注入 <html> 之后', () => {
    const html = '<html><body><script>plugin()</script></body></html>'
    const out = injectBridge(html, BRIDGE)
    expect(out.indexOf(BRIDGE)).toBeGreaterThan(out.indexOf('<html>'))
    expect(out.indexOf(BRIDGE)).toBeLessThan(out.indexOf('plugin()'))
  })

  it('片段 HTML 时整体前置', () => {
    const html = '<div>hello</div><script>plugin()</script>'
    const out = injectBridge(html, BRIDGE)
    expect(out.startsWith(BRIDGE)).toBe(true)
    expect(out.indexOf(BRIDGE)).toBeLessThan(out.indexOf('plugin()'))
  })

  it('保留原 HTML 内容不变', () => {
    const html = '<!doctype html><html><head></head><body><p>abc</p></body></html>'
    const out = injectBridge(html, BRIDGE)
    expect(out).toContain('<p>abc</p>')
    expect(out).toContain('<!doctype html>')
    // 桥在 head 内，且位于 doctype 之后
    expect(out.indexOf(BRIDGE)).toBeGreaterThan(out.indexOf('<!doctype html>'))
  })
})
