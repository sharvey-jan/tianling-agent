import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import adb from '../../desktop/adb-mcp.js'

const {
  createAdbMcpServer,
  parseDevices,
  parseListeningPorts,
  isEmulatorSerial,
  pickDevice,
  parseUiXml,
  visibleNodes,
  findElements,
  formatElements,
  uiSignature,
  swipeCoords,
  encodeInputText,
  isAsciiText,
  pngSize,
  parseForeground,
} = adb as Record<string, any>

const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.demo" content-desc="" clickable="false" long-clickable="false" scrollable="false" enabled="true" bounds="[0,0][540,960]"><node index="0" text="登录" resource-id="com.demo:id/btn_login" class="android.widget.Button" package="com.demo" content-desc="" clickable="true" long-clickable="false" scrollable="false" enabled="true" password="false" bounds="[100,200][300,260]" /><node index="1" text="" resource-id="com.demo:id/et_name" class="android.widget.EditText" package="com.demo" content-desc="请输入账号" clickable="true" long-clickable="true" scrollable="false" enabled="true" password="false" bounds="[50,300][450,360]" /></node></hierarchy>`

describe('ADB 设备解析', () => {
  it('解析序列号、状态与机型并去重', () => {
    const list = parseDevices(
      'List of devices attached\n127.0.0.1:5555\tdevice product:x model:MI_9 transport_id:1\nemulator-5554\toffline\n127.0.0.1:5555\tdevice\n* daemon started\n',
    )
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ serial: '127.0.0.1:5555', state: 'device', model: 'MI_9' })
    expect(list[1]).toMatchObject({ serial: 'emulator-5554', state: 'offline', model: '' })
  })

  it('识别模拟器序列号', () => {
    expect(isEmulatorSerial('emulator-5554')).toBe(true)
    expect(isEmulatorSerial('127.0.0.1:5555')).toBe(true)
    expect(isEmulatorSerial('localhost:62001')).toBe(true)
    expect(isEmulatorSerial('a1b2c3d4e5')).toBe(false)
  })

  it('挑选设备：当前设备优先，其次网络/模拟器，最后第一台', () => {
    const devices = [
      { serial: 'usb123', state: 'device' },
      { serial: 'emulator-5554', state: 'device' },
      { serial: '127.0.0.1:5555', state: 'device' },
    ]
    expect(pickDevice(devices, 'emulator-5554')).toBe('emulator-5554')
    expect(pickDevice(devices, 'gone')).toBe('127.0.0.1:5555')
    expect(pickDevice([{ serial: 'usb123', state: 'device' }], '')).toBe('usb123')
    expect(pickDevice([{ serial: 'usb123', state: 'offline' }], '')).toBe('')
  })

  it('从 netstat / ss 输出提取监听端口', () => {
    const win = '  TCP    0.0.0.0:5555           0.0.0.0:0              LISTENING       22448\n  TCP    127.0.0.1:5037         0.0.0.0:0              LISTENING       17764\n  TCP    0.0.0.0:80             0.0.0.0:0              ESTABLISHED     1\n'
    expect(parseListeningPorts(win)).toEqual([5555, 5037])
    const ss = 'LISTEN 0 5 127.0.0.1:7555 0.0.0.0:*\nLISTEN 0 5 [::1]:62001 [::]:*\n'
    expect(parseListeningPorts(ss)).toEqual([7555, 62001])
    expect(parseListeningPorts('')).toEqual([])
  })

  it('解析前台应用', () => {
    expect(parseForeground('    mResumedActivity: ActivityRecord{e94ed75 u0 com.android.launcher3/.Launcher t2}')).toBe(
      'com.android.launcher3/.Launcher',
    )
    expect(parseForeground('', 'mCurrentFocus=Window{a1 u0 com.demo/com.demo.MainActivity}')).toBe('com.demo/com.demo.MainActivity')
    expect(parseForeground('no component here')).toBe('')
  })
})

describe('UI 层级解析', () => {
  const nodes = parseUiXml(XML)

  it('按文档顺序编号并记录层级与中心坐标', () => {
    expect(nodes).toHaveLength(3)
    expect(nodes[0]).toMatchObject({ index: 0, depth: 0, cls: 'FrameLayout' })
    expect(nodes[1]).toMatchObject({
      index: 1,
      depth: 1,
      cls: 'Button',
      text: '登录',
      id: 'com.demo:id/btn_login',
      clickable: true,
      center: { x: 200, y: 230 },
    })
    expect(nodes[2]).toMatchObject({ index: 2, editable: true, desc: '请输入账号', longClickable: true })
  })

  it('只展示带文本或可操作的节点', () => {
    expect(visibleNodes(nodes).map((n: any) => n.index)).toEqual([1, 2])
    expect(visibleNodes(nodes, { clickableOnly: true }).map((n: any) => n.index)).toEqual([1, 2])
    expect(visibleNodes(nodes, { filter: '账号' }).map((n: any) => n.index)).toEqual([2])
    expect(visibleNodes(nodes, { filter: 'btn_login' }).map((n: any) => n.index)).toEqual([1])
  })

  it('按条件查找元素：包含/精确/序号/多条件交集', () => {
    expect(findElements(nodes, { text: '登' }).map((n: any) => n.index)).toEqual([1])
    expect(findElements(nodes, { text: '登', match: 'exact' })).toEqual([])
    expect(findElements(nodes, { text: '登录', match: 'exact' }).map((n: any) => n.index)).toEqual([1])
    expect(findElements(nodes, { id: 'btn_login' }).map((n: any) => n.index)).toEqual([1])
    expect(findElements(nodes, { desc: '请输入账号' }).map((n: any) => n.index)).toEqual([2])
    expect(findElements(nodes, { cls: 'EditText' }).map((n: any) => n.index)).toEqual([2])
    expect(findElements(nodes, { index: 2 }).map((n: any) => n.index)).toEqual([2])
    expect(findElements(nodes, { index: 9 })).toEqual([])
    expect(findElements(nodes, { text: '登录', cls: 'EditText' })).toEqual([])
    expect(findElements(nodes, {})).toEqual([])
  })

  it('清单带序号、中心坐标与缩进', () => {
    const text = formatElements(visibleNodes(nodes))
    expect(text).toContain('[#1] Button text="登录" id=com.demo:id/btn_login clickable')
    expect(text).toContain('center=(200,230)')
    expect(text.split('\n')[0].startsWith(' ')).toBe(true)
  })

  it('界面指纹随文本变化', () => {
    const a = uiSignature(nodes)
    const changed = nodes.map((n: any) => (n.index === 1 ? { ...n, text: '注册' } : n))
    expect(uiSignature(changed)).not.toBe(a)
    expect(uiSignature(parseUiXml(XML))).toBe(a)
  })

  it('方向化滑动坐标以屏幕中心为基准', () => {
    expect(swipeCoords('up', 540, 960, 0.6)).toEqual({ x1: 270, y1: 768, x2: 270, y2: 192 })
    expect(swipeCoords('down', 540, 960, 0.6)).toEqual({ x1: 270, y1: 192, x2: 270, y2: 768 })
    expect(swipeCoords('left', 540, 960, 0.5)).toEqual({ x1: 405, y1: 480, x2: 135, y2: 480 })
    expect(swipeCoords('right', 540, 960, 0.5)).toEqual({ x1: 135, y1: 480, x2: 405, y2: 480 })
    expect(swipeCoords('diag', 540, 960)).toBeNull()
  })
})

describe('输入与截图辅助', () => {
  it('input text 转义：空格转 %s、单引号转义、控制字符剔除', () => {
    expect(encodeInputText('hello world')).toBe("'hello%sworld'")
    expect(encodeInputText("it's")).toBe("'it'\\''s'")
    expect(encodeInputText('a\nb')).toBe("'a%sb'")
    expect(encodeInputText('   ')).toBe("'%s%s%s'")
    expect(encodeInputText('')).toBe('')
  })

  it('区分 ASCII 与非 ASCII 文本', () => {
    expect(isAsciiText('hello world 123!')).toBe(true)
    expect(isAsciiText('line1\nline2')).toBe(true)
    expect(isAsciiText('你好')).toBe(false)
    expect(isAsciiText('ok✓')).toBe(false)
  })

  it('读取 PNG 宽高', () => {
    const png = Buffer.alloc(24)
    png[0] = 0x89
    png[1] = 0x50
    png[2] = 0x4e
    png[3] = 0x47
    png.writeUInt32BE(540, 16)
    png.writeUInt32BE(960, 20)
    expect(pngSize(png)).toEqual({ width: 540, height: 960 })
    expect(pngSize(Buffer.from('not a png'))).toBeNull()
  })
})

describe('MCP 服务（桩依赖）', () => {
  const calls: string[][] = []
  const devicesOut = 'List of devices attached\n127.0.0.1:5555\tdevice product:x model:MI_9\n'
  const fakeAdb = async (args: string[]) => {
    calls.push(args)
    const key = args.join(' ')
    const ok = (out = '') => ({ code: 0, out, err: '', buffer: Buffer.alloc(0) })
    if (key.includes('devices')) return ok(devicesOut)
    if (key.includes('uiautomator dump')) return ok(XML)
    if (key.includes('ime list')) return ok('')
    return ok()
  }

  async function withServer(
    deps: Record<string, unknown>,
    fn: (call: (name: string, args?: Record<string, unknown>) => Promise<any>) => Promise<void>,
  ) {
    const server = await createAdbMcpServer(deps, 0)
    const port = (server.address() as { port: number }).port
    let id = 0
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }),
      })
      return res.json()
    }
    try {
      await fn(call)
    } finally {
      server.close()
    }
  }

  const textOf = (r: any) => r?.result?.content?.[0]?.text ?? ''

  it('tools/list 返回全部工具与入参结构', async () => {
    const server = await createAdbMcpServer({ getMode: () => 'full', requestApproval: async () => true }, 0)
    const port = (server.address() as { port: number }).port
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    const json: any = await res.json()
    server.close()
    const names = json.result.tools.map((t: any) => t.name)
    expect(names).toContain('adb_tap_element')
    expect(names).toContain('adb_current_app')
    expect(names).toHaveLength(21)
    expect(json.result.tools.every((t: any) => t.description && t.inputSchema?.type === 'object')).toBe(true)
  })

  it('本机能力关闭时不给工具、调用被拒', async () => {
    await withServer({ getMode: () => 'off', requestApproval: async () => true, execAdb: fakeAdb }, async (call) => {
      const r = await call('adb_devices')
      expect(r.error?.message).toContain('本机能力已关闭')
    })
  })

  it('未知工具返回错误', async () => {
    await withServer({ getMode: () => 'full', requestApproval: async () => true, execAdb: fakeAdb }, async (call) => {
      const r = await call('adb_nope')
      expect(r.error?.code).toBe(-32602)
    })
  })

  it('按文本点击：抓到元素后按中心坐标点击', async () => {
    calls.length = 0
    await withServer({ getMode: () => 'full', requestApproval: async () => true, execAdb: fakeAdb }, async (call) => {
      const r = await call('adb_tap_element', { text: '登录' })
      expect(textOf(r)).toContain('已点击')
      expect(calls.some((c) => c.join(' ') === '-s 127.0.0.1:5555 shell input tap 200 230')).toBe(true)
    })
  })

  it('按文本点击找不到元素时列出候选', async () => {
    await withServer({ getMode: () => 'full', requestApproval: async () => true, execAdb: fakeAdb }, async (call) => {
      const r = await call('adb_tap_element', { text: '不存在' })
      expect(r.result?.isError).toBe(true)
      expect(textOf(r)).toContain('未找到匹配元素')
      expect(textOf(r)).toContain('[#1]')
    })
  })

  it('等待元素出现：命中即返回', async () => {
    await withServer({ getMode: () => 'full', requestApproval: async () => true, execAdb: fakeAdb }, async (call) => {
      const r = await call('adb_wait_for', { text: '登录', timeoutMs: 1000 })
      expect(textOf(r)).toContain('元素已出现')
    })
  })

  it('ASCII 文本走 input text；中文缺 ADBKeyboard 时给出指引', async () => {
    calls.length = 0
    await withServer({ getMode: () => 'full', requestApproval: async () => true, execAdb: fakeAdb }, async (call) => {
      const ascii = await call('adb_input_text', { text: 'hello world' })
      expect(textOf(ascii)).toContain('文本已输入')
      expect(calls.some((c) => c.join(' ').includes("input text 'hello%sworld'"))).toBe(true)
      const cn = await call('adb_input_text', { text: '你好' })
      expect(cn.result?.isError).toBe(true)
      expect(textOf(cn)).toContain('ADBKeyboard')
    })
  })

  it('写操作需要审批，只读工具不需要', async () => {
    await withServer({ getMode: () => 'ask', requestApproval: async () => false, execAdb: fakeAdb }, async (call) => {
      const denied = await call('adb_tap', { x: 1, y: 2 })
      expect(denied.error?.message).toContain('拒绝')
      const read = await call('adb_devices')
      expect(textOf(read)).toContain('在线设备')
    })
  })

  it('截图：保存 PNG 并回传图片内容；inline=false 时只回文本', async () => {
    const png = Buffer.alloc(24)
    png[0] = 0x89
    png[1] = 0x50
    png[2] = 0x4e
    png[3] = 0x47
    png.writeUInt32BE(540, 16)
    png.writeUInt32BE(960, 20)
    const shotAdb = async (args: string[]) => {
      const key = args.join(' ')
      const empty = { code: 0, out: '', err: '', buffer: Buffer.alloc(0) }
      if (key.includes('devices')) return { ...empty, out: devicesOut }
      if (key.includes('screencap')) return { ...empty, buffer: png }
      return empty
    }
    const shotPath = path.join(os.tmpdir(), `tianling-shot-test-${process.pid}.png`)
    try {
      await withServer({ getMode: () => 'full', requestApproval: async () => true, execAdb: shotAdb }, async (call) => {
        const r = await call('adb_screenshot', { path: shotPath })
        expect(textOf(r)).toContain('截图已保存')
        expect(textOf(r)).toContain('540x960')
        const img = r.result.content.find((c: any) => c.type === 'image')
        expect(img.mimeType).toBe('image/png')
        expect(img.data).toBe(png.toString('base64'))
        const only = await call('adb_screenshot', { path: shotPath, inline: false })
        expect(only.result.content.map((c: any) => c.type)).toEqual(['text'])
      })
    } finally {
      fs.rmSync(shotPath, { force: true })
    }
  })
})
