/**
 * 内置 Android 模拟器 ADB MCP 桥：
 * - 对外：127.0.0.1:17393/mcp（Streamable HTTP 的最小子集，JSON 响应）
 * - 执行：调用本机 adb 命令（PATH / ANDROID_HOME / TIANLING_ADB_PATH）
 * - 端口：adb 协议统一，各家模拟器仅端口不同；adb_connect 支持自动探测常见端口
 * - 审批：本机能力关闭时 tools/list 返回空；「需审批」模式下写操作逐次确认；
 *   「完全控制」模式下 requestApproval 直接放行
 */
const http = require('http')
const fs = require('fs')
const fsp = fs.promises
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { getMode, requestApproval } = require('./host')

const PORT = Number(process.env.TIANLING_ADB_MCP_PORT) || 17393
const MAX_BODY = 1024 * 1024

/** 各家安卓模拟器常见 adb 端口（adb connect 127.0.0.1:<port>）。 */
const COMMON_PORTS = [5555, 5557, 5556, 5565, 5575, 7555, 16384, 62001, 62025, 21503, 26944]

let server = null
let adbPath

function clip(s, n) {
  const text = String(s ?? '')
  return text.length > n ? `${text.slice(0, n)}…` : text
}

function findAdb() {
  if (adbPath !== undefined) return adbPath
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb'
  const candidates = []
  if (process.env.TIANLING_ADB_PATH) candidates.push(process.env.TIANLING_ADB_PATH)
  for (const root of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
    if (root) candidates.push(path.join(root, 'platform-tools', exe))
  }
  const home = os.homedir()
  if (process.platform === 'win32') {
    candidates.push(path.join(home, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', exe))
  } else if (process.platform === 'darwin') {
    candidates.push(path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', 'adb'))
  } else {
    candidates.push(path.join(home, 'Android', 'Sdk', 'platform-tools', 'adb'))
  }
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c)) {
        adbPath = c
        return adbPath
      }
    } catch {
      // 忽略候选路径检查失败
    }
  }
  // 回退到 PATH 中的 adb（找不到时由 spawn 的 ENOENT 给出友好提示）
  adbPath = exe
  return adbPath
}

function spawnErrorMessage(e) {
  if (e && e.code === 'ENOENT') {
    return '未找到 adb 命令：请安装 Android SDK Platform-Tools 并把 adb 加入 PATH，或设置环境变量 TIANLING_ADB_PATH 指向 adb.exe（也可使用模拟器自带的 adb）'
  }
  return `无法启动 adb：${(e && e.message) || e}`
}

function execAdb(args, opts = {}) {
  const bin = findAdb()
  const timeoutMs = Math.min(240000, Math.max(1000, Number(opts.timeoutMs) || 30000))
  const binary = opts.binary === true
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      reject(new Error(spawnErrorMessage(e)))
      return
    }
    const outChunks = []
    const errChunks = []
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        // 忽略杀进程失败
      }
      reject(new Error(`adb 命令执行超时（${timeoutMs}ms）：${args.join(' ')}`))
    }, timeoutMs)
    child.stdout.on('data', (c) => outChunks.push(c))
    child.stderr.on('data', (c) => errChunks.push(c))
    child.on('error', (e) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(spawnErrorMessage(e)))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const outBuf = Buffer.concat(outChunks)
      const errBuf = Buffer.concat(errChunks)
      resolve({
        code: code == null ? -1 : code,
        buffer: outBuf,
        out: binary ? '' : outBuf.toString('utf8'),
        err: errBuf.toString('utf8'),
      })
    })
  })
}

function formatResult(r) {
  const parts = [String(r.out || '').trim(), String(r.err || '').trim()].filter(Boolean)
  let text = parts.join('\n')
  if (!text) text = `（adb 无输出，退出码 ${r.code}）`
  else if (r.code !== 0) text += `\n（退出码 ${r.code}）`
  return text
}

function actionText(r, okMsg) {
  const parts = [String(r.out || '').trim(), String(r.err || '').trim()].filter(Boolean)
  if (!parts.length && r.code === 0) return okMsg
  return formatResult(r)
}

function argString(args, key) {
  const v = args && args[key]
  if (v === undefined || v === null) return ''
  return String(v).trim()
}

function argInt(args, key, def) {
  const raw = args && args[key]
  if (raw === undefined || raw === null || raw === '') return def
  const n = Number(raw)
  return Number.isFinite(n) ? Math.trunc(n) : NaN
}

function parseDevices(text) {
  const list = []
  const seen = new Set()
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim()
    if (!t || /^List of devices/i.test(t) || t.startsWith('*')) continue
    const m = t.match(/^(\S+)\s+(device|offline|unauthorized|recovery|sideload|bootloader)\b/)
    if (m && !seen.has(m[1])) {
      seen.add(m[1])
      list.push({ serial: m[1], state: m[2], raw: t })
    }
  }
  return list
}

async function resolveDevice(preferred) {
  const d = String(preferred || '').trim()
  if (d) return d
  const r = await execAdb(['devices'], { timeoutMs: 12000 })
  const devices = parseDevices(r.out)
  const online = devices.filter((x) => x.state === 'device')
  if (!online.length) {
    throw new Error(
      '未发现已连接的设备/模拟器：请先启动模拟器，再调用 adb_connect（不传端口会自动探测 MuMu、雷电、夜神、BlueStacks 等常见端口）；或通过 USB 连接手机并开启调试',
    )
  }
  return online[0].serial
}

function decodeXml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function attrMap(raw) {
  const map = {}
  const re = /([\w:-]+)="([^"]*)"/g
  let m
  while ((m = re.exec(raw))) map[m[1]] = decodeXml(m[2])
  return map
}

function boundsCenter(bounds) {
  const m = String(bounds || '').match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/)
  if (!m) return null
  const x1 = Number(m[1])
  const y1 = Number(m[2])
  const x2 = Number(m[3])
  const y2 = Number(m[4])
  return { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) }
}

/** 把 uiautomator dump 的 XML 摘要成便于模型理解的元素清单（仅保留文本/描述/可点击节点）。 */
function summarizeUiXml(xml, limit = 150) {
  const out = []
  let total = 0
  const re = /<node\b([^>]*?)\/?>/g
  let m
  while ((m = re.exec(String(xml || '')))) {
    const a = attrMap(m[1])
    const text = String(a.text || '').trim()
    const desc = String(a['content-desc'] || '').trim()
    const clickable = a.clickable === 'true'
    total++
    if (!text && !desc && !clickable) continue
    if (out.length >= limit) continue
    const parts = []
    const cls = String(a.class || '').split('.').pop()
    if (cls) parts.push(cls)
    if (text) parts.push(`text="${clip(text, 80)}"`)
    if (desc) parts.push(`desc="${clip(desc, 80)}"`)
    if (a['resource-id']) parts.push(`id=${a['resource-id']}`)
    if (clickable) parts.push('clickable=true')
    if (a.bounds) {
      const center = boundsCenter(a.bounds)
      parts.push(`bounds=${a.bounds}${center ? ` center=(${center.x},${center.y})` : ''}`)
    }
    out.push(`- ${parts.join(' ')}`)
  }
  if (!out.length) return `共解析 ${total} 个节点，但没有带文本或可点击的元素`
  const more = out.length >= limit ? `，仅显示前 ${limit} 个` : ''
  return `共解析 ${total} 个节点（带文本 / 描述的可见元素${more}，center 可直接作为 adb_tap 坐标）：\n${out.join('\n')}`
}

/** 给设备端 `input text` 转义：空格转 %s，单引号做 shell 转义后整段用单引号包裹。 */
function encodeInputText(text) {
  const clean = String(text ?? '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(/\r?\n/g, ' ')
    .replace(/ /g, '%s')
  if (!clean) return ''
  return `'${clean.replace(/'/g, `'\\''`)}'`
}

async function connectPort(host, port, timeoutMs) {
  const r = await execAdb(['connect', `${host}:${port}`], { timeoutMs })
  const text = [String(r.out || '').trim(), String(r.err || '').trim()].filter(Boolean).join('\n')
  const ok = /connected to/i.test(text) && !/(failed|cannot|refused|unable|error)/i.test(text)
  return { port, ok, text }
}

const TOOLS = [
  {
    name: 'adb_devices',
    readOnly: true,
    description: '列出当前已连接的 Android 设备/模拟器（序列号与状态）。操作模拟器前先调用它确认连接。',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const r = await execAdb(['devices', '-l'], { timeoutMs: 12000 })
      const text = formatResult(r)
      const online = parseDevices(r.out).filter((d) => d.state === 'device')
      if (!online.length) {
        return `${text}\n\n当前没有状态为 device 的在线设备。请启动模拟器后调用 adb_connect（不传 port 会自动探测常见端口）。`
      }
      return `在线设备 ${online.length} 台：\n${text}`
    },
  },
  {
    name: 'adb_connect',
    readOnly: false,
    description:
      '连接安卓模拟器/设备。各家模拟器 adb 端口不同：不传 port 时自动探测常见端口（MuMu 7555/16384、雷电 5555/5557、夜神 62001/62025、BlueStacks 5555/5556/5565/5575、逍遥 21503、海马 26944 等）；已知端口可直接传 host + port。',
    inputSchema: {
      type: 'object',
      properties: {
        host: { type: 'string', description: '主机地址，默认 127.0.0.1' },
        port: { type: 'integer', description: 'adb 端口；不传则自动探测常见端口' },
        timeoutMs: { type: 'integer', description: '单个端口连接超时毫秒，默认 5000，最大 20000' },
      },
    },
    run: async (args) => {
      const host = argString(args, 'host') || '127.0.0.1'
      if (!/^[A-Za-z0-9_.:-]+$/.test(host)) throw new Error(`主机地址不合法：${host}`)
      const timeoutMs = Math.min(20000, Math.max(1500, argInt(args, 'timeoutMs', 5000) || 5000))
      const port = argInt(args, 'port', 0)
      if (port) {
        if (!(port >= 1 && port <= 65535)) throw new Error('端口需在 1-65535 之间')
        const res = await connectPort(host, port, timeoutMs)
        if (!res.ok) throw new Error(`连接 ${host}:${port} 失败：${res.text || '无输出'}`)
        const dev = await execAdb(['devices'], { timeoutMs: 12000 })
        return `连接成功：${host}:${port}\n${res.text}\n\n当前设备列表：\n${formatResult(dev)}`
      }
      const okList = []
      for (const p of COMMON_PORTS) {
        try {
          const res = await connectPort(host, p, timeoutMs)
          if (res.ok) okList.push(`- ${host}:${p}：${res.text.replace(/\s+/g, ' ')}`)
        } catch {
          // 单端口失败继续尝试其他端口
        }
      }
      const dev = await execAdb(['devices'], { timeoutMs: 12000 })
      const devicesText = formatResult(dev)
      if (!okList.length) {
        return `未在常见端口上发现模拟器（已尝试 ${COMMON_PORTS.join(', ')}）。\n请确认模拟器已启动；若使用特殊端口，请把端口告诉智能体后再调用 adb_connect(port=端口)。\n\n当前设备列表：\n${devicesText}`
      }
      return `已自动连接模拟器：\n${okList.join('\n')}\n\n当前设备列表：\n${devicesText}`
    },
  },
  {
    name: 'adb_shell',
    readOnly: false,
    description:
      '在已连接的 Android 设备/模拟器上执行 adb shell 命令（如查看当前 Activity、dumpsys、pm、settings 等）。避免交互式或长时间运行命令。',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '设备端 shell 命令，如 dumpsys window | grep mCurrentFocus' },
        device: { type: 'string', description: '设备序列号（可选，多设备时指定）' },
      },
      required: ['command'],
    },
    run: async (args) => {
      const command = argString(args, 'command')
      if (!command) throw new Error('缺少 command 参数')
      if (command.length > 4000) throw new Error('命令过长（上限 4000 字符）')
      const serial = await resolveDevice(args.device)
      const r = await execAdb(['-s', serial, 'shell', command], { timeoutMs: 60000 })
      return formatResult(r)
    },
  },
  {
    name: 'adb_ui_dump',
    readOnly: true,
    description:
      '抓取当前屏幕 UI 层级（uiautomator dump），返回可读元素清单：文本、描述、资源 id、是否可点击、bounds 与中心坐标 center。是模拟器自动化定位按钮/输入框的首选方式。',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args) => {
      const serial = await resolveDevice(args.device)
      const remote = '/sdcard/tianling_ui.xml'
      const dump = await execAdb(['-s', serial, 'shell', `uiautomator dump ${remote}`], { timeoutMs: 25000 })
      const dumpText = formatResult(dump)
      if (/ERROR|ERROR:|could not|failed/i.test(`${dump.out} ${dump.err}`)) {
        throw new Error(`UI 层级抓取失败：${dumpText}`)
      }
      const cat = await execAdb(['-s', serial, 'exec-out', 'cat', remote], { timeoutMs: 15000 })
      const xml = String(cat.out || '').trim()
      if (!xml.includes('<node')) {
        throw new Error(`UI 层级读取失败：${formatResult(cat)}`)
      }
      return summarizeUiXml(xml)
    },
  },
  {
    name: 'adb_screenshot',
    readOnly: true,
    description: '截取当前模拟器屏幕并保存为 PNG 文件，返回本机文件路径。用于确认界面状态或留证。',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: '设备序列号（可选）' },
        path: { type: 'string', description: '保存到本机的路径（可选，默认系统临时目录）' },
      },
    },
    run: async (args) => {
      const serial = await resolveDevice(args.device)
      const r = await execAdb(['-s', serial, 'exec-out', 'screencap', '-p'], { binary: true, timeoutMs: 30000 })
      const errText = String(r.err || '').trim()
      if (r.code !== 0 || !r.buffer.length) {
        const bufText = r.buffer.toString('utf8').trim()
        throw new Error(`截屏失败：${[bufText, errText].filter(Boolean).join('\n') || `adb 退出码 ${r.code}`}`)
      }
      if (!(r.buffer[0] === 0x89 && r.buffer[1] === 0x50 && r.buffer[2] === 0x4e && r.buffer[3] === 0x47)) {
        throw new Error(`截屏返回的不是 PNG 数据：${clip(r.buffer.toString('utf8').trim() || errText, 200)}`)
      }
      const rawPath = argString(args, 'path')
      const target = rawPath
        ? path.resolve(rawPath)
        : path.join(os.tmpdir(), `tianling-shot-${Date.now()}.png`)
      await fsp.mkdir(path.dirname(target), { recursive: true })
      await fsp.writeFile(target, r.buffer)
      return `截图已保存：${target}（${r.buffer.length} 字节，PNG）`
    },
  },
  {
    name: 'adb_tap',
    readOnly: false,
    description: '点击屏幕坐标（像素），坐标可用 adb_ui_dump 返回的 center。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'integer', description: '横坐标像素' },
        y: { type: 'integer', description: '纵坐标像素' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['x', 'y'],
    },
    run: async (args) => {
      const x = argInt(args, 'x', NaN)
      const y = argInt(args, 'y', NaN)
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('x / y 必须是整数像素坐标')
      const serial = await resolveDevice(args.device)
      const r = await execAdb(['-s', serial, 'shell', `input tap ${x} ${y}`], { timeoutMs: 15000 })
      return actionText(r, `已点击 (${x}, ${y})`)
    },
  },
  {
    name: 'adb_swipe',
    readOnly: false,
    description: '在屏幕上滑动：从 (x1,y1) 滑到 (x2,y2)，duration 为毫秒数（默认 300）。',
    inputSchema: {
      type: 'object',
      properties: {
        x1: { type: 'integer', description: '起点 x' },
        y1: { type: 'integer', description: '起点 y' },
        x2: { type: 'integer', description: '终点 x' },
        y2: { type: 'integer', description: '终点 y' },
        duration: { type: 'integer', description: '滑动时长毫秒，默认 300' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['x1', 'y1', 'x2', 'y2'],
    },
    run: async (args) => {
      const x1 = argInt(args, 'x1', NaN)
      const y1 = argInt(args, 'y1', NaN)
      const x2 = argInt(args, 'x2', NaN)
      const y2 = argInt(args, 'y2', NaN)
      if (![x1, y1, x2, y2].every(Number.isFinite)) throw new Error('x1 / y1 / x2 / y2 必须是整数像素坐标')
      let duration = argInt(args, 'duration', 300)
      if (!Number.isFinite(duration)) duration = 300
      duration = Math.min(10000, Math.max(50, duration))
      const serial = await resolveDevice(args.device)
      const r = await execAdb(['-s', serial, 'shell', `input swipe ${x1} ${y1} ${x2} ${y2} ${duration}`], {
        timeoutMs: 20000,
      })
      return actionText(r, `已滑动 (${x1}, ${y1}) → (${x2}, ${y2})，${duration}ms`)
    },
  },
  {
    name: 'adb_input_text',
    readOnly: false,
    description: '向当前聚焦的输入框输入文本（先点击输入框使其聚焦）。英文、数字与常见符号最可靠，中文取决于设备输入法。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要输入的文本' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['text'],
    },
    run: async (args) => {
      const encoded = encodeInputText(args && args.text)
      if (!encoded) throw new Error('缺少 text 参数')
      const serial = await resolveDevice(args.device)
      const r = await execAdb(['-s', serial, 'shell', `input text ${encoded}`], { timeoutMs: 20000 })
      return actionText(r, '文本已输入')
    },
  },
  {
    name: 'adb_keyevent',
    readOnly: false,
    description: '发送按键事件，如 HOME、BACK、ENTER、MENU、DEL、VOLUME_UP、POWER，或数字 keycode（如 4）。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '按键名或 keycode 数字' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['key'],
    },
    run: async (args) => {
      const key = argString(args, 'key')
      if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error('key 需为按键名（如 BACK）或数字 keycode')
      const serial = await resolveDevice(args.device)
      const r = await execAdb(['-s', serial, 'shell', `input keyevent ${key}`], { timeoutMs: 15000 })
      return actionText(r, `已发送按键 ${key}`)
    },
  },
  {
    name: 'adb_launch',
    readOnly: false,
    description: '启动应用：传入包名（如 com.example.app），可选 Activity（如 .MainActivity）。不传 Activity 时通过 monkey 启动启动页。',
    inputSchema: {
      type: 'object',
      properties: {
        package: { type: 'string', description: '应用包名' },
        activity: { type: 'string', description: 'Activity 名（可选）' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['package'],
    },
    run: async (args) => {
      const pkg = argString(args, 'package')
      if (!/^[A-Za-z0-9_.]+$/.test(pkg)) throw new Error('package 需为合法包名，如 com.example.app')
      const activity = argString(args, 'activity')
      if (activity && !/^[A-Za-z0-9_.$/]+$/.test(activity)) throw new Error('activity 不合法')
      const serial = await resolveDevice(args.device)
      const cmd = activity
        ? `am start -n ${pkg}/${activity}`
        : `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`
      const r = await execAdb(['-s', serial, 'shell', cmd], { timeoutMs: 25000 })
      return formatResult(r)
    },
  },
  {
    name: 'adb_stop_app',
    readOnly: false,
    description: '强制停止应用（am force-stop）：传入包名。',
    inputSchema: {
      type: 'object',
      properties: {
        package: { type: 'string', description: '应用包名' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['package'],
    },
    run: async (args) => {
      const pkg = argString(args, 'package')
      if (!/^[A-Za-z0-9_.]+$/.test(pkg)) throw new Error('package 需为合法包名，如 com.example.app')
      const serial = await resolveDevice(args.device)
      const r = await execAdb(['-s', serial, 'shell', `am force-stop ${pkg}`], { timeoutMs: 15000 })
      return actionText(r, `已停止 ${pkg}`)
    },
  },
  {
    name: 'adb_packages',
    readOnly: true,
    description: '列出设备上已安装的应用包名，默认只列第三方应用，可用 filter 关键词过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        thirdParty: { type: 'boolean', description: '是否只列第三方应用，默认 true' },
        filter: { type: 'string', description: '按包名子串过滤（可选，不区分大小写）' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args) => {
      const serial = await resolveDevice(args.device)
      const thirdParty = args && args.thirdParty === false ? false : true
      const filter = argString(args, 'filter').toLowerCase()
      const r = await execAdb(['-s', serial, 'shell', `pm list packages${thirdParty ? ' -3' : ''}`], {
        timeoutMs: 15000,
      })
      let lines = String(r.out || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.startsWith('package:'))
        .map((l) => l.slice('package:'.length))
      if (filter) lines = lines.filter((p) => p.toLowerCase().includes(filter))
      if (!lines.length) return `未找到${filter ? `包含「${filter}」的` : ''}应用包名`
      return `共 ${lines.length} 个应用包名：\n${lines.join('\n')}`
    },
  },
  {
    name: 'adb_install',
    readOnly: false,
    description: '安装本机 APK 到设备（默认 -r 覆盖安装），path 为本机 APK 绝对路径。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '本机 APK 文件绝对路径' },
        reinstall: { type: 'boolean', description: '是否覆盖安装（-r），默认 true' },
        grant: { type: 'boolean', description: '是否授予全部运行时权限（-g），默认 false' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['path'],
    },
    run: async (args) => {
      const raw = argString(args, 'path')
      if (!raw) throw new Error('缺少 path 参数')
      const apk = path.resolve(raw)
      try {
        const st = await fsp.stat(apk)
        if (!st.isFile()) throw new Error('不是文件')
      } catch {
        throw new Error(`APK 文件不存在：${apk}`)
      }
      const serial = await resolveDevice(args.device)
      const cmd = ['-s', serial, 'install']
      if (!args || args.reinstall !== false) cmd.push('-r')
      if (args && args.grant === true) cmd.push('-g')
      cmd.push(apk)
      const r = await execAdb(cmd, { timeoutMs: 180000 })
      return formatResult(r)
    },
  },
  {
    name: 'adb_push',
    readOnly: false,
    description: '把本机文件推送到设备（adb push），例如发送测试图片/文档到 /sdcard/Download/。',
    inputSchema: {
      type: 'object',
      properties: {
        local: { type: 'string', description: '本机文件绝对路径' },
        remote: { type: 'string', description: '设备端路径，如 /sdcard/Download/a.txt' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['local', 'remote'],
    },
    run: async (args) => {
      const localRaw = argString(args, 'local')
      const remote = argString(args, 'remote')
      if (!localRaw || !remote) throw new Error('缺少 local 或 remote 参数')
      if (remote.startsWith('-')) throw new Error('remote 路径不合法')
      const local = path.resolve(localRaw)
      try {
        const st = await fsp.stat(local)
        if (!st.isFile()) throw new Error('不是文件')
      } catch {
        throw new Error(`本机文件不存在：${local}`)
      }
      const serial = await resolveDevice(args.device)
      const r = await execAdb(['-s', serial, 'push', local, remote], { timeoutMs: 120000 })
      return formatResult(r)
    },
  },
]

function approvalDetail(name, args) {
  let body = ''
  try {
    body = JSON.stringify(args ?? {})
  } catch {
    body = String(args ?? '')
  }
  return `工具：${name}\n参数：${clip(body, 500)}`
}

async function handleRpc(msg, deps) {
  const method = msg && msg.method
  const id = msg && Object.prototype.hasOwnProperty.call(msg, 'id') ? msg.id : undefined
  const params = (msg && msg.params) || {}
  const isNotification = id === undefined

  if (method === 'initialize') {
    return {
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'tianling-adb', version: '1.0.0' },
      },
      headers: { 'Mcp-Session-Id': 'tianling-adb' },
    }
  }
  if (isNotification) return { accepted: true }

  if (deps.getMode() === 'off') {
    if (method === 'tools/list') return { result: { tools: [] } }
    return { error: { code: -32000, message: '本机能力已关闭，请在「设置 → 本机能力」中开启' } }
  }

  try {
    if (method === 'tools/list') {
      const tools = TOOLS.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }))
      return { result: { tools } }
    }
    if (method === 'tools/call') {
      const name = String(params.name || '')
      const tool = TOOLS.find((t) => t.name === name)
      if (!tool) return { error: { code: -32602, message: `未知的 ADB 工具：${name}` } }
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      if (!tool.readOnly) {
        const allowed = await deps.requestApproval(
          'command',
          '执行模拟器 ADB 操作',
          approvalDetail(name, args),
          `mcp:adb:${name}`,
        )
        if (!allowed) return { error: { code: -32000, message: '用户拒绝了该模拟器操作' } }
      }
      const text = await tool.run(args)
      return { result: { content: [{ type: 'text', text: String(text || '（无输出）') }] } }
    }
    return { error: { code: -32601, message: `不支持的方法：${String(method)}` } }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return { result: { content: [{ type: 'text', text: message }], isError: true } }
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function createHandler(deps) {
  return async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: 'Not Found' } }))
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: 'Method Not Allowed' } }))
      return
    }

    let payload
    try {
      payload = JSON.parse(await readBody(req))
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: String(e.message || e) } }))
      return
    }

    const messages = Array.isArray(payload) ? payload : [payload]
    const replies = []
    let headers = {}
    let onlyNotifications = true
    for (const msg of messages) {
      const out = await handleRpc(msg, deps)
      if (out && out.headers) headers = { ...headers, ...out.headers }
      if (out && out.accepted) continue
      onlyNotifications = false
      const id = msg && Object.prototype.hasOwnProperty.call(msg, 'id') ? msg.id : null
      if (out && out.error) replies.push({ jsonrpc: '2.0', id, error: out.error })
      else replies.push({ jsonrpc: '2.0', id, result: out ? out.result : {} })
    }

    if (onlyNotifications) {
      res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end()
      return
    }
    const body = JSON.stringify(Array.isArray(payload) ? replies : replies[0])
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
    res.end(body)
  }
}

/** 用给定依赖与端口启动一个 ADB MCP HTTP 服务（测试可注入桩依赖）。 */
function createAdbMcpServer(deps, port = PORT) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(createHandler(deps))
    s.once('error', reject)
    s.listen(port, '127.0.0.1', () => {
      s.off('error', reject)
      s.on('error', (e) => console.error('[tianling-adb-mcp] 服务错误：', e))
      resolve(s)
    })
  })
}

function startAdbMcpBridge() {
  if (server) return Promise.resolve()
  return createAdbMcpServer({ getMode, requestApproval }, PORT).then((s) => {
    server = s
  })
}

function stopAdbMcpBridge() {
  if (server) {
    server.close()
    server = null
  }
}

module.exports = {
  startAdbMcpBridge,
  stopAdbMcpBridge,
  createAdbMcpServer,
  summarizeUiXml,
  encodeInputText,
  parseDevices,
  COMMON_PORTS,
}
