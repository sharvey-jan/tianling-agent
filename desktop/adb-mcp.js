/**
 * 内置 Android 模拟器 ADB MCP 桥：
 * - 对外：127.0.0.1:17393/mcp（Streamable HTTP 的最小子集，JSON 响应）
 * - 执行：调用本机 adb 命令（PATH / ANDROID_HOME / TIANLING_ADB_PATH）
 * - 端口：adb 协议统一，各家模拟器仅端口不同；adb_connect 优先探测本机正在监听的常见端口，再并行兜底
 * - 设备：记住「当前设备」，多设备时优先模拟器；全部掉线时自动重连一次
 * - 界面：uiautomator 抓取后解析成带序号的元素清单，支持按文本/描述/资源 id 一步点击、等待元素出现与界面稳定
 * - 输入：ASCII 走 input text，中文/非 ASCII 自动切到 ADBKeyboard 广播（未安装时给出明确指引）
 * - 审批：本机能力关闭时 tools/list 返回空；「需审批」模式下写操作逐次确认；
 *   「完全控制」模式下 requestApproval 直接放行
 */
const http = require('http')
const fs = require('fs')
const fsp = fs.promises
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const PORT = Number(process.env.TIANLING_ADB_MCP_PORT) || 17393
const MAX_BODY = 1024 * 1024
/** 单个工具返回给模型的文本上限：避免 dumpsys / logcat 之类的大输出撑爆上下文 */
const MAX_TEXT = 6000

/** 各家安卓模拟器常见 adb 端口（adb connect 127.0.0.1:<port>）。 */
const COMMON_PORTS = [5555, 5557, 5556, 5565, 5575, 7555, 16384, 62001, 62025, 21503, 26944]

let server = null
let adbPath
/** 当前设备序列号：多设备时后续工具默认作用在它上面（可用 adb_select_device 切换） */
let currentDevice = String(process.env.TIANLING_ADB_DEVICE || '').trim()
/** 最近一次 UI 层级：adb_tap_element 可用 fresh=false 直接复用其中的序号 */
const dumpCache = new Map()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

function clip(s, n) {
  const text = String(s ?? '')
  return text.length > n ? `${text.slice(0, n)}…` : text
}

/** 超长输出截断并注明，避免模型误以为内容就这么多 */
function clipText(s, n = MAX_TEXT) {
  const text = String(s ?? '')
  return text.length > n ? `${text.slice(0, n)}\n…（输出过长，已截断，共 ${text.length} 字符）` : text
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

/** 执行本机（非设备端）命令，只取 stdout；失败或超时返回空串（调用方按「拿不到就兜底」处理） */
function execHost(cmd, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      resolve('')
      return
    }
    const chunks = []
    let settled = false
    const done = (text) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(text)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 忽略杀进程失败
      }
      done('')
    }, timeoutMs)
    child.stdout.on('data', (c) => chunks.push(c))
    child.on('error', () => done(''))
    child.on('close', () => done(Buffer.concat(chunks).toString('utf8')))
  })
}

function formatResult(r) {
  const parts = [String(r.out || '').trim(), String(r.err || '').trim()].filter(Boolean)
  let text = parts.join('\n')
  if (!text) text = `（adb 无输出，退出码 ${r.code}）`
  else if (r.code !== 0) text += `\n（退出码 ${r.code}）`
  return clipText(text)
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

/** 从 adb devices（-l）输出里解析设备：序列号、状态与机型。 */
function parseDevices(text) {
  const list = []
  const seen = new Set()
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim()
    if (!t || /^List of devices/i.test(t) || t.startsWith('*')) continue
    const m = t.match(/^(\S+)\s+(device|offline|unauthorized|recovery|sideload|bootloader)\b/)
    if (m && !seen.has(m[1])) {
      seen.add(m[1])
      const model = t.match(/\bmodel:(\S+)/)
      list.push({ serial: m[1], state: m[2], model: model ? model[1] : '', raw: t })
    }
  }
  return list
}

/** 序列号看起来像模拟器/网络设备（adb connect 形式或 emulator-xxxx）。 */
function isEmulatorSerial(serial) {
  const s = String(serial || '')
  return /^emulator-\d+$/i.test(s) || /^(?:\d{1,3}(?:\.\d{1,3}){3}|localhost):\d+$/i.test(s)
}

/** 在在线设备里挑一台：优先沿用当前设备，其次模拟器，最后第一台。 */
function pickDevice(devices, current) {
  const online = devices.filter((d) => d.state === 'device')
  if (!online.length) return ''
  if (current && online.some((d) => d.serial === current)) return current
  const net = online.find((d) => /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(d.serial) || /^localhost:\d+$/.test(d.serial))
  if (net) return net.serial
  const emu = online.find((d) => isEmulatorSerial(d.serial))
  return (emu || online[0]).serial
}

/** 从 netstat / ss 输出里提取正在监听的本机 TCP 端口（取每行第一个「地址:端口」）。 */
function parseListeningPorts(text) {
  const ports = new Set()
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!/LISTEN/i.test(line)) continue
    const m = line.match(/(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]|\*):(\d{1,5})\b/)
    if (m) ports.add(Number(m[1]))
  }
  return [...ports].filter((p) => p > 0 && p <= 65535)
}

async function listListeningPorts() {
  try {
    const text =
      process.platform === 'win32'
        ? await execHost('netstat', ['-ano', '-p', 'TCP'])
        : (await execHost('ss', ['-ltn'])) || (await execHost('netstat', ['-ltn']))
    return parseListeningPorts(text)
  } catch {
    return []
  }
}

async function connectPort(host, port, timeoutMs, adb) {
  const r = await adb(['connect', `${host}:${port}`], { timeoutMs })
  const text = [String(r.out || '').trim(), String(r.err || '').trim()].filter(Boolean).join('\n')
  const ok = /connected to/i.test(text) && !/(failed|cannot|refused|unable|error)/i.test(text)
  return { port, ok, text }
}

/** 并行探测多个端口（限制并发，避免把 adb 服务端打满）。 */
async function probePorts(host, ports, timeoutMs, adb, concurrency = 4) {
  const ok = []
  let next = 0
  const worker = async () => {
    while (next < ports.length) {
      const p = ports[next++]
      try {
        const res = await connectPort(host, p, timeoutMs, adb)
        if (res.ok) ok.push(res)
      } catch {
        // 单端口失败继续尝试其他端口
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ports.length) }, worker))
  return ok.sort((a, b) => ports.indexOf(a.port) - ports.indexOf(b.port))
}

async function listDevices(adb) {
  const r = await adb(['devices', '-l'], { timeoutMs: 12000 })
  return { raw: r, devices: parseDevices(r.out) }
}

function formatDeviceList(devices, raw) {
  if (!devices.length) return formatResult(raw)
  return devices
    .map((d) => {
      const cur = d.serial === currentDevice ? ' ← 当前设备' : ''
      const model = d.model ? ` model=${d.model}` : ''
      return `- ${d.serial}（${d.state}）${model}${cur}`
    })
    .join('\n')
}

const NO_DEVICE_HINT =
  '未发现已连接的设备/模拟器：请先启动模拟器，再调用 adb_connect（不传端口会自动探测 MuMu、雷电、夜神、BlueStacks 等常见端口）；或通过 USB 连接手机并开启调试'

/** 解析目标设备：显式指定 > 当前设备（仍在线）> 模拟器 > 第一台在线；全掉线时自动重连一次。 */
async function resolveDevice(preferred, adb) {
  const d = String(preferred || '').trim()
  if (d) return d
  let r = await adb(['devices'], { timeoutMs: 12000 })
  let devices = parseDevices(r.out)
  if (!devices.some((x) => x.state === 'device')) {
    // 设备掉线/未连接：只探测本机正在监听的常见端口，够快也不打扰用户
    const ports = (await listListeningPorts()).filter((p) => COMMON_PORTS.includes(p))
    if (ports.length) {
      await probePorts('127.0.0.1', ports, 2500, adb)
      r = await adb(['devices'], { timeoutMs: 12000 })
      devices = parseDevices(r.out)
    }
  }
  const pick = pickDevice(devices, currentDevice)
  if (!pick) throw new Error(NO_DEVICE_HINT)
  currentDevice = pick
  return pick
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

/**
 * 把 uiautomator dump 的 XML 解析成元素数组（保持文档顺序，index 即元素序号）。
 * depth 为层级深度，用于在清单里还原嵌套关系。
 */
function parseUiXml(xml) {
  const nodes = []
  const re = /<node\b([^>]*?)(\/?)>|<\/node>/g
  let depth = 0
  let m
  while ((m = re.exec(String(xml || '')))) {
    if (m[0] === '</node>') {
      depth = Math.max(0, depth - 1)
      continue
    }
    const a = attrMap(m[1])
    const clsFull = String(a.class || '')
    nodes.push({
      index: nodes.length,
      depth,
      cls: clsFull.split('.').pop() || '',
      clsFull,
      package: a.package || '',
      id: a['resource-id'] || '',
      text: String(a.text || '').trim(),
      desc: String(a['content-desc'] || '').trim(),
      clickable: a.clickable === 'true',
      longClickable: a['long-clickable'] === 'true',
      editable: /EditText/i.test(clsFull),
      password: a.password === 'true',
      scrollable: a.scrollable === 'true',
      checked: a.checked === 'true',
      enabled: a.enabled !== 'false',
      bounds: a.bounds || '',
      center: boundsCenter(a.bounds),
    })
    if (!m[2]) depth++
  }
  return nodes
}

/** 值得展示给模型的节点：带文本/描述，或可点击/可长按/可输入。 */
function visibleNodes(nodes, opts = {}) {
  const filter = String(opts.filter || '').trim().toLowerCase()
  return nodes.filter((n) => {
    if (!(n.text || n.desc || n.clickable || n.longClickable || n.editable)) return false
    if (opts.clickableOnly && !n.clickable) return false
    if (filter) {
      const hay = `${n.text} ${n.desc} ${n.id} ${n.clsFull}`.toLowerCase()
      if (!hay.includes(filter)) return false
    }
    return true
  })
}

/** 按文本 / 描述 / 资源 id / 类名 / 序号查找元素；多个条件同时给出时取交集。 */
function findElements(nodes, q = {}) {
  const exact = q.match === 'exact'
  const hit = (v, t) => (exact ? v === t : v.toLowerCase().includes(t.toLowerCase()))
  if (q.index !== undefined && q.index !== null && Number.isFinite(Number(q.index))) {
    const n = nodes[Number(q.index)]
    return n ? [n] : []
  }
  const text = String(q.text ?? '').trim()
  const desc = String(q.desc ?? '').trim()
  const id = String(q.id ?? '').trim()
  const cls = String(q.cls ?? '').trim()
  if (!text && !desc && !id && !cls) return []
  return nodes.filter((n) => {
    if (text && !hit(n.text, text)) return false
    if (desc && !hit(n.desc, desc)) return false
    if (id && !hit(n.id, id)) return false
    if (cls && !hit(n.cls, cls) && !hit(n.clsFull, cls)) return false
    return true
  })
}

function formatElement(n) {
  const parts = [`[#${n.index}]`]
  if (n.cls) parts.push(n.cls)
  if (n.text) parts.push(`text="${clip(n.text, 60)}"`)
  if (n.desc) parts.push(`desc="${clip(n.desc, 60)}"`)
  if (n.id) parts.push(`id=${n.id}`)
  if (n.editable) parts.push('editable')
  if (n.clickable) parts.push('clickable')
  else if (n.longClickable) parts.push('longClickable')
  if (n.scrollable) parts.push('scrollable')
  if (n.checked) parts.push('checked')
  if (!n.enabled) parts.push('disabled')
  if (n.bounds) parts.push(`bounds=${n.bounds}${n.center ? ` center=(${n.center.x},${n.center.y})` : ''}`)
  return `${' '.repeat(Math.min(8, n.depth))}${parts.join(' ')}`
}

function formatElements(nodes) {
  return nodes.map(formatElement).join('\n')
}

/** 界面指纹：用于判断界面是否还在变化（等待稳定）。 */
function uiSignature(nodes) {
  return visibleNodes(nodes)
    .map((n) => `${n.index}:${n.text}:${n.desc}:${n.id}:${n.bounds}`)
    .join('|')
}

function queryOf(args) {
  return {
    text: argString(args, 'text'),
    desc: argString(args, 'desc'),
    id: argString(args, 'id'),
    cls: argString(args, 'cls'),
    index: args && args.index !== undefined && args.index !== null && args.index !== '' ? Number(args.index) : NaN,
    match: argString(args, 'match') === 'exact' ? 'exact' : 'contains',
  }
}

function queryText(q) {
  const parts = []
  if (Number.isFinite(q.index)) parts.push(`index=${q.index}`)
  if (q.text) parts.push(`text="${q.text}"`)
  if (q.desc) parts.push(`desc="${q.desc}"`)
  if (q.id) parts.push(`id="${q.id}"`)
  if (q.cls) parts.push(`cls="${q.cls}"`)
  return parts.join(' ') || '（未给出条件）'
}

function notFoundMessage(nodes, q) {
  const shown = visibleNodes(nodes).slice(0, 15)
  return `未找到匹配元素（${queryText(q)}）。当前界面带文本或可操作的元素（最多 15 个）：\n${shown.length ? formatElements(shown) : '（无）'}`
}

/** 抓取当前界面元素：优先 exec-out /dev/tty（一次往返、不落盘），失败再退回临时文件。 */
async function dumpUi(serial, adb, timeoutMs = 25000) {
  const direct = await adb(['-s', serial, 'exec-out', 'uiautomator', 'dump', '/dev/tty'], { timeoutMs })
  let xml = String(direct.out || '')
  const start = xml.indexOf('<?xml')
  if (start > 0) xml = xml.slice(start)
  if (!xml.includes('<node')) {
    const remote = '/sdcard/tianling_ui.xml'
    const dump = await adb(['-s', serial, 'shell', `uiautomator dump ${remote}`], { timeoutMs })
    const dumpText = formatResult(dump)
    if (/ERROR|could not|failed/i.test(`${dump.out} ${dump.err}`)) {
      throw new Error(`UI 层级抓取失败：${dumpText}`)
    }
    const cat = await adb(['-s', serial, 'exec-out', 'cat', remote], { timeoutMs: Math.min(15000, timeoutMs) })
    xml = String(cat.out || '').trim()
    if (!xml.includes('<node')) throw new Error(`UI 层级读取失败：${formatResult(cat)}`)
  }
  const nodes = parseUiXml(xml)
  if (!nodes.length) throw new Error('UI 层级为空：当前界面可能正在切换，或处于锁屏/黑屏状态')
  dumpCache.set(serial, { nodes, at: Date.now() })
  return nodes
}

async function screenSize(serial, adb) {
  const r = await adb(['-s', serial, 'shell', 'wm size'], { timeoutMs: 10000 })
  const text = String(r.out || '')
  const m = text.match(/Override size:\s*(\d+)x(\d+)/i) || text.match(/Physical size:\s*(\d+)x(\d+)/i)
  if (!m) throw new Error(`无法获取屏幕尺寸：${formatResult(r)}`)
  return { width: Number(m[1]), height: Number(m[2]) }
}

/** 方向化滑动坐标：以屏幕中心为基准，ratio 为滑动距离占半屏的比例。 */
function swipeCoords(direction, width, height, ratio = 0.6) {
  const cx = Math.round(width / 2)
  const cy = Math.round(height / 2)
  const dx = Math.round((width / 2) * ratio)
  const dy = Math.round((height / 2) * ratio)
  switch (String(direction || '').toLowerCase()) {
    case 'up':
      return { x1: cx, y1: cy + dy, x2: cx, y2: cy - dy }
    case 'down':
      return { x1: cx, y1: cy - dy, x2: cx, y2: cy + dy }
    case 'left':
      return { x1: cx + dx, y1: cy, x2: cx - dx, y2: cy }
    case 'right':
      return { x1: cx - dx, y1: cy, x2: cx + dx, y2: cy }
    default:
      return null
  }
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

function isAsciiText(text) {
  return /^[\x09\x0a\x0d\x20-\x7e]*$/.test(String(text ?? ''))
}

function shellQuote(text) {
  return `'${String(text ?? '').replace(/'/g, `'\\''`)}'`
}

/** 读取 PNG 头里的宽高（IHDR），用于告诉模型截图对应的屏幕分辨率。 */
function pngSize(buf) {
  if (!buf || buf.length < 24) return null
  if (!(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)) return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

/** 从 dumpsys 输出里提取「包名/Activity」。 */
function parseForeground(...texts) {
  for (const t of texts) {
    const m = String(t || '').match(/([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)/)
    if (m && m[1].includes('.')) return `${m[1]}/${m[2]}`
  }
  return ''
}

/** 校验文本是否真的落进了输入框：true 已落地；false 没看到；null 抓不到界面或只有密码框，无法判断。 */
async function textLanded(serial, text, adb) {
  let nodes
  try {
    nodes = await dumpUi(serial, adb, 12000)
  } catch {
    return null
  }
  const probe = text.trim()
  const edits = nodes.filter((n) => n.editable)
  if (!edits.length) return null
  if (edits.some((n) => !n.password && (n.text.includes(probe) || n.desc.includes(probe)))) return true
  return edits.every((n) => n.password) ? null : false
}

/** 中文等非 ASCII 文本：临时切到 ADBKeyboard，用广播把文本送进当前输入框，之后恢复原输入法。 */
async function inputUnicodeText(serial, text, adb, keepIme) {
  // ime list 默认只列已启用的输入法，新装的 ADBKeyboard 需要 -a 才会出现
  const list = await adb(['-s', serial, 'shell', 'ime list -s -a'], { timeoutMs: 10000 })
  const imes = String(list.out || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  let ime = imes.find((id) => /adbkeyboard/i.test(id))
  if (!ime) {
    // 个别机型不支持 -a：退回按包名判断，用 ADBKeyboard 的固定输入法 id
    const pkg = await adb(['-s', serial, 'shell', 'pm list packages com.android.adbkeyboard'], { timeoutMs: 10000 })
    if (/com\.android\.adbkeyboard/.test(String(pkg.out || ''))) ime = 'com.android.adbkeyboard/.AdbIME'
  }
  if (!ime) {
    throw new Error(
      '当前设备无法直接输入中文等非 ASCII 文本：adb input text 只支持 ASCII。解决办法：① 在设备上安装 ADBKeyboard（APK 路径可用 adb_install 安装），之后本工具会自动启用它完成输入；② 或用 adb_tap_element 点软键盘/候选字。',
    )
  }
  const prevRes = await adb(['-s', serial, 'shell', 'settings get secure default_input_method'], { timeoutMs: 10000 })
  const prev = String(prevRes.out || '').trim()
  await adb(['-s', serial, 'shell', `ime enable ${ime}`], { timeoutMs: 10000 })
  await adb(['-s', serial, 'shell', `ime set ${ime}`], { timeoutMs: 10000 })
  await sleep(800) // 等新输入法绑定输入框，否则广播会被丢弃
  const b64 = Buffer.from(text, 'utf8').toString('base64')
  const plain = `am broadcast -a ADB_INPUT_TEXT --es msg ${shellQuote(text)}`
  try {
    const r = await adb(['-s', serial, 'shell', `am broadcast -a ADB_INPUT_B64 --es msg ${b64}`], { timeoutMs: 15000 })
    const out = `${r.out || ''} ${r.err || ''}`
    let landed = null
    if (r.code !== 0 || /Exception|result=-1/i.test(out)) {
      // 旧版 ADBKeyboard 不支持 B64，直接用明文广播
      await adb(['-s', serial, 'shell', plain], { timeoutMs: 15000 })
      await sleep(600)
      landed = await textLanded(serial, text, adb)
    } else {
      await sleep(600)
      landed = await textLanded(serial, text, adb)
      if (landed === false) {
        // 广播被接受了但文本没落地：换明文广播再试一次
        await adb(['-s', serial, 'shell', plain], { timeoutMs: 15000 })
        await sleep(600)
        landed = await textLanded(serial, text, adb)
      }
    }
    if (landed === false) {
      return `已发送输入广播，但没在输入框里检测到「${clip(text, 20)}」：请确认输入框已聚焦、ADBKeyboard 能正常工作，或改用 adb_tap_element 点软键盘`
    }
    return `已通过 ADBKeyboard 输入文本（${Array.from(text).length} 字）${landed === null ? '（未能校验是否落地）' : ''}`
  } finally {
    if (!keepIme && prev && prev !== ime && prev !== 'null') {
      await adb(['-s', serial, 'shell', `ime set ${prev}`], { timeoutMs: 10000 }).catch(() => {})
    }
  }
}

const TOOLS = [
  {
    name: 'adb_devices',
    readOnly: true,
    description: '列出当前已连接的 Android 设备/模拟器（序列号、状态、机型），并标出当前设备。操作模拟器前先调用它确认连接。',
    inputSchema: { type: 'object', properties: {} },
    run: async (_args, adb) => {
      const { raw, devices } = await listDevices(adb)
      const online = devices.filter((d) => d.state === 'device')
      if (!online.length) {
        return `${formatResult(raw)}\n\n当前没有状态为 device 的在线设备。请启动模拟器后调用 adb_connect（不传 port 会自动探测常见端口）。`
      }
      return `在线设备 ${online.length} 台${currentDevice ? `（当前设备：${currentDevice}）` : ''}：\n${formatDeviceList(devices, raw)}\n\n多设备时可用 adb_select_device 切换当前设备。`
    },
  },
  {
    name: 'adb_select_device',
    readOnly: true,
    description: '设置后续 ADB 工具默认作用的「当前设备」（传入 adb_devices 里的序列号）。多设备/多模拟器时使用。',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: '设备序列号，如 127.0.0.1:5555 或 emulator-5554' },
      },
      required: ['device'],
    },
    run: async (args, adb) => {
      const serial = argString(args, 'device')
      if (!serial) throw new Error('缺少 device 参数')
      const { raw, devices } = await listDevices(adb)
      const hit = devices.find((d) => d.serial === serial)
      if (!hit) throw new Error(`没有找到设备 ${serial}。当前设备列表：\n${formatDeviceList(devices, raw)}`)
      if (hit.state !== 'device') throw new Error(`设备 ${serial} 当前状态为 ${hit.state}，不可操作`)
      currentDevice = serial
      return `当前设备已设为 ${serial}\n${formatDeviceList(devices, raw)}`
    },
  },
  {
    name: 'adb_connect',
    readOnly: false,
    description:
      '连接安卓模拟器/设备。各家模拟器 adb 端口不同：不传 port 时先探测本机正在监听的常见端口（MuMu 7555/16384、雷电 5555/5557、夜神 62001/62025、BlueStacks 5555/5556/5565/5575、逍遥 21503、海马 26944 等），再并行兜底；已知端口可直接传 host + port。',
    inputSchema: {
      type: 'object',
      properties: {
        host: { type: 'string', description: '主机地址，默认 127.0.0.1' },
        port: { type: 'integer', description: 'adb 端口；不传则自动探测常见端口' },
        timeoutMs: { type: 'integer', description: '单个端口连接超时毫秒，默认 4000，最大 20000' },
      },
    },
    run: async (args, adb) => {
      const host = argString(args, 'host') || '127.0.0.1'
      if (!/^[A-Za-z0-9_.:-]+$/.test(host)) throw new Error(`主机地址不合法：${host}`)
      const timeoutMs = clamp(argInt(args, 'timeoutMs', 4000) || 4000, 1500, 20000)
      const port = argInt(args, 'port', 0)
      if (port) {
        if (!(port >= 1 && port <= 65535)) throw new Error('端口需在 1-65535 之间')
        const res = await connectPort(host, port, timeoutMs, adb)
        if (!res.ok) throw new Error(`连接 ${host}:${port} 失败：${res.text || '无输出'}`)
        const { raw, devices } = await listDevices(adb)
        if (devices.some((d) => d.serial === `${host}:${port}` && d.state === 'device')) currentDevice = `${host}:${port}`
        return `连接成功：${host}:${port}\n${res.text}\n\n当前设备列表：\n${formatDeviceList(devices, raw)}`
      }
      const listening = (await listListeningPorts()).filter((p) => COMMON_PORTS.includes(p))
      const rest = COMMON_PORTS.filter((p) => !listening.includes(p))
      let okList = listening.length ? await probePorts(host, listening, timeoutMs, adb) : []
      const fast = okList.length > 0
      if (!okList.length) okList = await probePorts(host, rest, timeoutMs, adb)
      const { raw, devices } = await listDevices(adb)
      if (okList.length) {
        const serial = `${host}:${okList[0].port}`
        if (devices.some((d) => d.serial === serial && d.state === 'device')) currentDevice = serial
      }
      if (!okList.length) {
        return `未在常见端口上发现模拟器（已尝试 ${COMMON_PORTS.join(', ')}）。\n请确认模拟器已启动；若使用特殊端口，请把端口告诉智能体后再调用 adb_connect(port=端口)。\n\n当前设备列表：\n${formatDeviceList(devices, raw)}`
      }
      return `已自动连接模拟器${fast ? '（本机监听端口命中）' : ''}：\n${okList
        .map((r) => `- ${host}:${r.port}：${r.text.replace(/\s+/g, ' ')}`)
        .join('\n')}\n\n当前设备列表：\n${formatDeviceList(devices, raw)}`
    },
  },
  {
    name: 'adb_current_app',
    readOnly: true,
    description: '查看设备当前状态：前台应用包名/Activity、屏幕分辨率与密度、亮屏/锁屏状态、当前输入法。开始操作前先调用它了解环境。',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: '设备序列号（可选，默认当前设备）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const safe = (p) => p.catch(() => ({ out: '', err: '', code: -1 }))
      const [act, win, sizeR, denR, wakeR, lockR, imeR] = await Promise.all([
        safe(
          adb(['-s', serial, 'shell', "dumpsys activity activities | grep -m1 -E 'mResumedActivity|topResumedActivity'"], {
            timeoutMs: 15000,
          }),
        ),
        safe(adb(['-s', serial, 'shell', "dumpsys window | grep -m1 -E 'mCurrentFocus|mFocusedApp'"], { timeoutMs: 15000 })),
        safe(adb(['-s', serial, 'shell', 'wm size'], { timeoutMs: 10000 })),
        safe(adb(['-s', serial, 'shell', 'wm density'], { timeoutMs: 10000 })),
        safe(adb(['-s', serial, 'shell', 'dumpsys power | grep -m1 mWakefulness'], { timeoutMs: 10000 })),
        safe(
          adb(['-s', serial, 'shell', "dumpsys window | grep -m1 -E 'mDreamingLockscreen|mShowingLockscreen'"], {
            timeoutMs: 10000,
          }),
        ),
        safe(adb(['-s', serial, 'shell', 'settings get secure default_input_method'], { timeoutMs: 10000 })),
      ])
      const foreground = parseForeground(act.out, win.out) || '（未解析到前台应用）'
      const sizeText = String(sizeR.out || '')
      const size = sizeText.match(/Override size:\s*(\d+)x(\d+)/i) || sizeText.match(/Physical size:\s*(\d+)x(\d+)/i)
      const density = String(denR.out || '').match(/density:\s*(\d+)/i)
      const wake = String(wakeR.out || '').match(/mWakefulness=(\w+)/)
      const lockText = String(lockR.out || '')
      const locked = /=(true|1)\b/.test(lockText)
      const ime = String(imeR.out || '').trim()
      return [
        `设备：${serial}`,
        `前台应用：${foreground}`,
        `屏幕：${size ? `${size[1]}x${size[2]}` : '（未知）'}${density ? `（密度 ${density[1]}）` : ''}`,
        `屏幕状态：${wake ? wake[1] : '（未知）'}；锁屏：${locked ? '是' : '否'}`,
        `输入法：${ime && ime !== 'null' ? ime : '（未知）'}`,
      ].join('\n')
    },
  },
  {
    name: 'adb_ui_dump',
    readOnly: true,
    description:
      '抓取当前屏幕 UI 层级并返回带序号 [#n] 的元素清单（文本、描述、资源 id、是否可点击、bounds 与中心坐标 center）。定位按钮/输入框首选；序号可直接用于 adb_tap_element 的 index，也可用 filter 按关键词筛选。',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: '按文本/描述/资源 id/类名关键词筛选（不区分大小写）' },
        limit: { type: 'integer', description: '最多返回多少个元素，默认 80，最大 300' },
        clickableOnly: { type: 'boolean', description: '只列可点击元素，默认 false' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const nodes = await dumpUi(serial, adb)
      const limit = clamp(argInt(args, 'limit', 80) || 80, 1, 300)
      const shown = visibleNodes(nodes, { filter: argString(args, 'filter'), clickableOnly: !!(args && args.clickableOnly) })
      if (!shown.length) {
        return `共解析 ${nodes.length} 个节点，但没有符合条件（带文本/描述或可操作）的元素。可用 adb_current_app 确认当前界面。`
      }
      const head = `设备 ${serial} · 共 ${nodes.length} 个节点，显示 ${Math.min(shown.length, limit)} 个（[#序号] 可用于 adb_tap_element 的 index）：`
      const body = formatElements(shown.slice(0, limit))
      const tail = shown.length > limit ? `\n…另有 ${shown.length - limit} 个元素未显示，可用 filter 或 limit 缩小范围` : ''
      return clipText(`${head}\n${body}${tail}`)
    },
  },
  {
    name: 'adb_tap_element',
    readOnly: false,
    description:
      '按文本/描述/资源 id/序号找到元素并一步点击（推荐，比自己换算坐标可靠）。text 默认包含匹配，可设 match=exact；index 为 adb_ui_dump 里的 [#序号]。找不到时会列出当前界面的候选元素。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '元素文本（与 desc/id/index 至少给一个）' },
        desc: { type: 'string', description: '元素 content-desc' },
        id: { type: 'string', description: '资源 id，可只给后缀（如 btn_ok）' },
        index: { type: 'integer', description: 'adb_ui_dump 里的元素序号 [#n]' },
        match: { type: 'string', description: 'contains（默认）或 exact' },
        occurrence: { type: 'integer', description: '命中多个时点第几个（从 0 起，默认 0）' },
        longPress: { type: 'boolean', description: '长按而不是点击，默认 false' },
        fresh: { type: 'boolean', description: '是否重新抓取界面，默认 true；false 时复用上次 adb_ui_dump 的序号' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const q = queryOf(args)
      if (!q.text && !q.desc && !q.id && !q.cls && !Number.isFinite(q.index)) {
        throw new Error('请至少提供 text / desc / id / index 之一')
      }
      const fresh = !(args && args.fresh === false)
      const cached = dumpCache.get(serial)
      const nodes = fresh || !cached ? await dumpUi(serial, adb) : cached.nodes
      const hits = findElements(nodes, q)
      if (!hits.length) throw new Error(notFoundMessage(nodes, q))
      const occ = clamp(argInt(args, 'occurrence', 0) || 0, 0, hits.length - 1)
      const pick = hits[occ]
      if (!pick.center) throw new Error(`元素 [#${pick.index}] 没有可点击的坐标（bounds=${pick.bounds || '空'}）`)
      const { x, y } = pick.center
      const longPress = !!(args && args.longPress)
      const r = longPress
        ? await adb(['-s', serial, 'shell', `input swipe ${x} ${y} ${x} ${y} 800`], { timeoutMs: 20000 })
        : await adb(['-s', serial, 'shell', `input tap ${x} ${y}`], { timeoutMs: 15000 })
      const what = `元素 [#${pick.index}] ${pick.text ? `text="${clip(pick.text, 40)}" ` : ''}${pick.desc ? `desc="${clip(pick.desc, 40)}" ` : ''}${
        pick.id ? `id=${pick.id} ` : ''
      }（命中 ${hits.length} 个，取第 ${occ + 1} 个）`
      return actionText(r, `已${longPress ? '长按' : '点击'} ${what}，坐标 (${x}, ${y})`)
    },
  },
  {
    name: 'adb_wait_for',
    readOnly: true,
    description: '等待某个元素出现（轮询 UI 层级），出现即返回该元素信息。点击跳转、加载完成后再操作前使用，避免操作太快失败。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '元素文本' },
        desc: { type: 'string', description: '元素 content-desc' },
        id: { type: 'string', description: '资源 id（可只给后缀）' },
        match: { type: 'string', description: 'contains（默认）或 exact' },
        timeoutMs: { type: 'integer', description: '最长等待毫秒，默认 8000，最大 30000' },
        intervalMs: { type: 'integer', description: '轮询间隔毫秒，默认 600' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const q = queryOf(args)
      if (!q.text && !q.desc && !q.id && !q.cls) throw new Error('请至少提供 text / desc / id 之一')
      const timeoutMs = clamp(argInt(args, 'timeoutMs', 8000) || 8000, 500, 30000)
      const intervalMs = clamp(argInt(args, 'intervalMs', 600) || 600, 200, 3000)
      const t0 = Date.now()
      let nodes = []
      let lastErr = ''
      while (true) {
        const left = timeoutMs - (Date.now() - t0)
        if (left <= 0) break
        try {
          // 每次抓取都受剩余时间约束，避免慢界面上超时被大幅拉长；留 3.5 秒下限保证能拿到元素清单
          nodes = await dumpUi(serial, adb, clamp(left + 800, 3500, 25000))
          const hits = findElements(nodes, q)
          if (hits.length) {
            return `元素已出现（等待 ${Date.now() - t0}ms，命中 ${hits.length} 个）：\n${formatElements(hits.slice(0, 5))}`
          }
        } catch (e) {
          lastErr = e instanceof Error ? e.message : String(e)
        }
        if (Date.now() - t0 >= timeoutMs) break
        await sleep(intervalMs)
      }
      const tail = lastErr ? `\n（最近一次抓取失败：${lastErr}）` : ''
      throw new Error(`等待 ${timeoutMs}ms 后仍未出现（${queryText(q)}）。${notFoundMessage(nodes, q)}${tail}`)
    },
  },
  {
    name: 'adb_wait_idle',
    readOnly: true,
    description: '等待界面稳定（连续两次抓取的元素完全一致）。点击/启动应用后用它等加载结束，再做下一步或截图。',
    inputSchema: {
      type: 'object',
      properties: {
        timeoutMs: { type: 'integer', description: '最长等待毫秒，默认 10000，最大 30000' },
        stableMs: { type: 'integer', description: '界面需保持不变多久才算稳定，默认 800' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const timeoutMs = clamp(argInt(args, 'timeoutMs', 10000) || 10000, 500, 30000)
      const stableMs = clamp(argInt(args, 'stableMs', 800) || 800, 200, 5000)
      const t0 = Date.now()
      let lastSig = ''
      let lastChange = Date.now()
      let nodes = []
      while (true) {
        const left = timeoutMs - (Date.now() - t0)
        if (left <= 0) break
        try {
          nodes = await dumpUi(serial, adb, clamp(left + 800, 3500, 25000))
        } catch {
          await sleep(250)
          continue
        }
        const sig = uiSignature(nodes)
        const now = Date.now()
        if (sig === lastSig && now - lastChange >= stableMs) {
          return `界面已稳定（等待 ${now - t0}ms，共 ${nodes.length} 个节点）。可用 adb_ui_dump 查看元素。`
        }
        if (sig !== lastSig) {
          lastSig = sig
          lastChange = now
        }
        await sleep(250)
      }
      return `等待 ${timeoutMs}ms 后界面仍在变化（最近一次共 ${nodes.length} 个节点）。可继续等待，或直接用 adb_ui_dump / adb_tap_element 操作。`
    },
  },
  {
    name: 'adb_tap',
    readOnly: false,
    description: '点击屏幕坐标（像素），坐标可用 adb_ui_dump 返回的 center。优先用 adb_tap_element 按元素点击。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'integer', description: '横坐标像素' },
        y: { type: 'integer', description: '纵坐标像素' },
        longPress: { type: 'boolean', description: '长按而不是点击，默认 false' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['x', 'y'],
    },
    run: async (args, adb) => {
      const x = argInt(args, 'x', NaN)
      const y = argInt(args, 'y', NaN)
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('x / y 必须是整数像素坐标')
      const serial = await resolveDevice(args.device, adb)
      const longPress = !!(args && args.longPress)
      const r = longPress
        ? await adb(['-s', serial, 'shell', `input swipe ${x} ${y} ${x} ${y} 800`], { timeoutMs: 20000 })
        : await adb(['-s', serial, 'shell', `input tap ${x} ${y}`], { timeoutMs: 15000 })
      return actionText(r, `已${longPress ? '长按' : '点击'} (${x}, ${y})`)
    },
  },
  {
    name: 'adb_swipe',
    readOnly: false,
    description:
      '在屏幕上滑动：给出 (x1,y1)→(x2,y2) 精确滑动，或只给 direction（up/down/left/right，手指移动方向；up 表示手指上滑、内容向下滚）按屏幕中心自动换算。',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', description: 'up / down / left / right（与 x1/y1/x2/y2 二选一）' },
        distance: { type: 'number', description: '方向滑动时滑动距离占半屏的比例，默认 0.6（0.1–0.95）' },
        x1: { type: 'integer', description: '起点 x' },
        y1: { type: 'integer', description: '起点 y' },
        x2: { type: 'integer', description: '终点 x' },
        y2: { type: 'integer', description: '终点 y' },
        duration: { type: 'integer', description: '滑动时长毫秒，默认 300' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      let duration = argInt(args, 'duration', 300)
      if (!Number.isFinite(duration)) duration = 300
      duration = clamp(duration, 50, 10000)
      const direction = argString(args, 'direction').toLowerCase()
      let c
      if (direction) {
        const { width, height } = await screenSize(serial, adb)
        const ratio = clamp(Number(args && args.distance) || 0.6, 0.1, 0.95)
        c = swipeCoords(direction, width, height, ratio)
        if (!c) throw new Error('direction 需为 up / down / left / right 之一')
      } else {
        const x1 = argInt(args, 'x1', NaN)
        const y1 = argInt(args, 'y1', NaN)
        const x2 = argInt(args, 'x2', NaN)
        const y2 = argInt(args, 'y2', NaN)
        if (![x1, y1, x2, y2].every(Number.isFinite)) {
          throw new Error('请给出 direction，或同时给出 x1 / y1 / x2 / y2 四个整数坐标')
        }
        c = { x1, y1, x2, y2 }
      }
      const r = await adb(['-s', serial, 'shell', `input swipe ${c.x1} ${c.y1} ${c.x2} ${c.y2} ${duration}`], {
        timeoutMs: 20000,
      })
      return actionText(r, `已滑动 (${c.x1}, ${c.y1}) → (${c.x2}, ${c.y2})，${duration}ms`)
    },
  },
  {
    name: 'adb_input_text',
    readOnly: false,
    description:
      '向当前聚焦的输入框输入文本（先用 adb_tap_element 点一下输入框使其聚焦）。英文、数字与常见符号直接输入；中文等非 ASCII 文本会自动切到 ADBKeyboard 输入（需设备已安装）。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要输入的文本' },
        keepIme: { type: 'boolean', description: '中文输入后是否保留 ADBKeyboard 为默认输入法，默认 false（自动恢复原输入法）' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
      required: ['text'],
    },
    run: async (args, adb) => {
      const text = args && args.text !== undefined && args.text !== null ? String(args.text) : ''
      if (!text.trim()) throw new Error('缺少 text 参数')
      const serial = await resolveDevice(args.device, adb)
      if (!isAsciiText(text)) return inputUnicodeText(serial, text, adb, !!(args && args.keepIme))
      const encoded = encodeInputText(text)
      if (!encoded) throw new Error('缺少 text 参数')
      const r = await adb(['-s', serial, 'shell', `input text ${encoded}`], { timeoutMs: 20000 })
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
    run: async (args, adb) => {
      const key = argString(args, 'key')
      if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error('key 需为按键名（如 BACK）或数字 keycode')
      const serial = await resolveDevice(args.device, adb)
      const r = await adb(['-s', serial, 'shell', `input keyevent ${key}`], { timeoutMs: 15000 })
      return actionText(r, `已发送按键 ${key}`)
    },
  },
  {
    name: 'adb_wake',
    readOnly: false,
    description: '唤醒屏幕，并可选上滑解锁（仅对没有密码的滑动锁屏有效）。黑屏或锁屏导致点不到元素时先调用它。',
    inputSchema: {
      type: 'object',
      properties: {
        unlock: { type: 'boolean', description: '是否上滑解锁，默认 true' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const unlock = !(args && args.unlock === false)
      await adb(['-s', serial, 'shell', 'input keyevent 224'], { timeoutMs: 10000 })
      await sleep(300)
      if (unlock) {
        const { width, height } = await screenSize(serial, adb)
        await adb(
          [
            '-s',
            serial,
            'shell',
            `input swipe ${Math.round(width / 2)} ${Math.round(height * 0.8)} ${Math.round(width / 2)} ${Math.round(height * 0.25)} 300`,
          ],
          { timeoutMs: 15000 },
        )
        await sleep(300)
      }
      return `已唤醒屏幕${unlock ? '并上滑解锁（仅对无密码的滑动锁屏有效）' : ''}`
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
    run: async (args, adb) => {
      const pkg = argString(args, 'package')
      if (!/^[A-Za-z0-9_.]+$/.test(pkg)) throw new Error('package 需为合法包名，如 com.example.app')
      const activity = argString(args, 'activity')
      if (activity && !/^[A-Za-z0-9_.$/]+$/.test(activity)) throw new Error('activity 不合法')
      const serial = await resolveDevice(args.device, adb)
      const cmd = activity ? `am start -n ${pkg}/${activity}` : `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`
      const r = await adb(['-s', serial, 'shell', cmd], { timeoutMs: 25000 })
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
    run: async (args, adb) => {
      const pkg = argString(args, 'package')
      if (!/^[A-Za-z0-9_.]+$/.test(pkg)) throw new Error('package 需为合法包名，如 com.example.app')
      const serial = await resolveDevice(args.device, adb)
      const r = await adb(['-s', serial, 'shell', `am force-stop ${pkg}`], { timeoutMs: 15000 })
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
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const thirdParty = args && args.thirdParty === false ? false : true
      const filter = argString(args, 'filter').toLowerCase()
      const r = await adb(['-s', serial, 'shell', `pm list packages${thirdParty ? ' -3' : ''}`], {
        timeoutMs: 15000,
      })
      let lines = String(r.out || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.startsWith('package:'))
        .map((l) => l.slice('package:'.length))
      if (filter) lines = lines.filter((p) => p.toLowerCase().includes(filter))
      if (!lines.length) return `未找到${filter ? `包含「${filter}」的` : ''}应用包名`
      return clipText(`共 ${lines.length} 个应用包名：\n${lines.join('\n')}`)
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
    run: async (args, adb) => {
      const raw = argString(args, 'path')
      if (!raw) throw new Error('缺少 path 参数')
      const apk = path.resolve(raw)
      try {
        const st = await fsp.stat(apk)
        if (!st.isFile()) throw new Error('不是文件')
      } catch {
        throw new Error(`APK 文件不存在：${apk}`)
      }
      const serial = await resolveDevice(args.device, adb)
      const cmd = ['-s', serial, 'install']
      if (!args || args.reinstall !== false) cmd.push('-r')
      if (args && args.grant === true) cmd.push('-g')
      cmd.push(apk)
      const r = await adb(cmd, { timeoutMs: 180000 })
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
    run: async (args, adb) => {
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
      const serial = await resolveDevice(args.device, adb)
      const r = await adb(['-s', serial, 'push', local, remote], { timeoutMs: 120000 })
      return formatResult(r)
    },
  },
  {
    name: 'adb_screenshot',
    readOnly: true,
    description: '截取当前模拟器屏幕并保存为 PNG 文件，返回本机文件路径与分辨率，并把截图内容一并回传给模型查看。用于确认界面状态或留证。',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: '设备序列号（可选）' },
        path: { type: 'string', description: '保存到本机的路径（可选，默认系统临时目录）' },
        inline: { type: 'boolean', description: '是否把截图内容回传给模型查看（默认 true；只看文件、不需要看图时设为 false 以节省 token）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const r = await adb(['-s', serial, 'exec-out', 'screencap', '-p'], { binary: true, timeoutMs: 30000 })
      const errText = String(r.err || '').trim()
      if (r.code !== 0 || !r.buffer.length) {
        const bufText = r.buffer.toString('utf8').trim()
        throw new Error(`截屏失败：${[bufText, errText].filter(Boolean).join('\n') || `adb 退出码 ${r.code}`}`)
      }
      if (!pngSize(r.buffer)) {
        throw new Error(`截屏返回的不是 PNG 数据：${clip(r.buffer.toString('utf8').trim() || errText, 200)}`)
      }
      const rawPath = argString(args, 'path')
      const target = rawPath ? path.resolve(rawPath) : path.join(os.tmpdir(), `tianling-shot-${Date.now()}.png`)
      await fsp.mkdir(path.dirname(target), { recursive: true })
      await fsp.writeFile(target, r.buffer)
      const size = pngSize(r.buffer)
      const text = `截图已保存：${target}（${r.buffer.length} 字节，PNG，${size.width}x${size.height}）`
      // 默认把截图内容一并回传，让模型能直接「看到」画面
      if (args.inline === false || args.inline === 'false') return text
      return { text, image: { mimeType: 'image/png', data: r.buffer.toString('base64') } }
    },
  },
  {
    name: 'adb_logcat',
    readOnly: true,
    description: '读取设备最近的日志（logcat -d，不会持续占用）。可按应用包名（自动解析 pid）、级别与关键词过滤，用于排查应用异常或确认操作是否生效。',
    inputSchema: {
      type: 'object',
      properties: {
        lines: { type: 'integer', description: '读取最近多少行，默认 100，最大 500' },
        level: { type: 'string', description: '最低级别：V / D / I / W / E（可选）' },
        package: { type: 'string', description: '只看该应用包名的日志（可选）' },
        grep: { type: 'string', description: '按关键词过滤（不区分大小写，可选）' },
        device: { type: 'string', description: '设备序列号（可选）' },
      },
    },
    run: async (args, adb) => {
      const serial = await resolveDevice(args.device, adb)
      const lines = clamp(argInt(args, 'lines', 100) || 100, 1, 500)
      const level = argString(args, 'level').toUpperCase()
      if (level && !/^[VDIWEF]$/.test(level)) throw new Error('level 需为 V / D / I / W / E 之一')
      const pkg = argString(args, 'package')
      if (pkg && !/^[A-Za-z0-9_.]+$/.test(pkg)) throw new Error('package 需为合法包名')
      const keyword = argString(args, 'grep').toLowerCase()
      let pid = ''
      if (pkg) {
        const r = await adb(['-s', serial, 'shell', `pidof ${pkg}`], { timeoutMs: 10000 })
        pid = String(r.out || '').trim().split(/\s+/)[0] || ''
      }
      const cmd = `logcat -d -t ${lines} -v brief${pid ? ` --pid ${pid}` : ''}${level ? ` '*:${level}'` : ''}`
      const r = await adb(['-s', serial, 'shell', cmd], { timeoutMs: 30000 })
      let out = String(r.out || '')
      // 拿不到 pid（应用未运行或系统没有 pidof）时退回按包名过滤
      if (pkg && !pid) out = out.split(/\r?\n/).filter((l) => l.includes(pkg)).join('\n')
      if (keyword) out = out.split(/\r?\n/).filter((l) => l.toLowerCase().includes(keyword)).join('\n')
      const scope = [pid ? `pid ${pid}` : '', pkg && !pid ? `包名 ${pkg}` : '', level ? `级别 ≥${level}` : '', keyword ? `关键词「${keyword}」` : '']
        .filter(Boolean)
        .join('，')
      if (!out.trim()) return `没有匹配的日志${scope ? `（${scope}）` : ''}`
      return clipText(`最近日志（${lines} 行${scope ? `，${scope}` : ''}）：\n${out.trim()}`)
    },
  },
  {
    name: 'adb_shell',
    readOnly: false,
    description:
      '在已连接的 Android 设备/模拟器上执行 adb shell 命令（如 dumpsys、pm、settings 等）。避免交互式或长时间运行命令；输出过长会被截断。',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '设备端 shell 命令，如 dumpsys window | grep mCurrentFocus' },
        device: { type: 'string', description: '设备序列号（可选，多设备时指定）' },
      },
      required: ['command'],
    },
    run: async (args, adb) => {
      const command = argString(args, 'command')
      if (!command) throw new Error('缺少 command 参数')
      if (command.length > 4000) throw new Error('命令过长（上限 4000 字符）')
      const serial = await resolveDevice(args.device, adb)
      const r = await adb(['-s', serial, 'shell', command], { timeoutMs: 60000 })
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
        serverInfo: { name: 'tianling-adb', version: '1.1.0' },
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
      const out = await tool.run(args, deps.execAdb || execAdb)
      // 工具可返回纯文本，或 { text, image: { mimeType, data(base64) } }（如截图）
      const content = []
      if (out && typeof out === 'object' && !Array.isArray(out)) {
        if (out.text) content.push({ type: 'text', text: String(out.text) })
        if (out.image && out.image.data) {
          content.push({ type: 'image', mimeType: String(out.image.mimeType || 'image/png'), data: String(out.image.data) })
        }
      } else {
        content.push({ type: 'text', text: String(out || '（无输出）') })
      }
      if (!content.length) content.push({ type: 'text', text: '（无输出）' })
      return { result: { content } }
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

/** 用给定依赖与端口启动一个 ADB MCP HTTP 服务（测试可注入桩依赖，含 execAdb）。 */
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
  // host.js 依赖 electron：只在真正启动时加载，测试可直接 import 本模块
  const { getMode, requestApproval } = require('./host')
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
  COMMON_PORTS,
  // 纯函数导出，便于单测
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
}
