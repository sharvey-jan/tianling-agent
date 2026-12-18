<script setup lang="ts">
/**
 * 对话主界面：消息渲染（Markdown/引用#qN/知识库来源/token 用量）、深度编排活动流、附件上传与图片压缩、
 * 消息动作与文件产物展示、代码块复制/预览、多格式下载菜单与工作流另存。
 * 弹窗/浮层层级：下载菜单与模型菜单为页内浮层（z-index 较低）；文件查看（含版本历史/对比）、
 * 代码预览、工作流列表/另存为均为 Teleport 到 body 的弹窗；「工作记录」由 App 外壳的面板承载。
 * 数据来源统一走 chat store；插件 messageAction 通过 executePluginAction 执行。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useChatStore } from '../stores/chat'
import { useSettingsStore } from '../stores/settings'
import { useToastStore } from '../stores/toast'
import { useArtifactStore } from '../stores/artifacts'
import { useWorkflowStore } from '../stores/workflows'
import { usePluginStore } from '../stores/plugins'
import { executePluginAction } from '../plugins/actions'
import { onInsertText } from '../plugins/bus'
import { api, type RagHit, type SandboxVersion, type Usage } from '../api/tianling'
import { fmtTokens, formatBytes, usageTotal } from '../utils/format'
import { isMarkdownPath, renderMarkdown } from '../utils/md'
import { locatorLabel } from '../utils/citations'
import { FULL_NAME } from '../config/app'
import { CHAT_TEMPLATES, DEEP_TEMPLATES } from '../config/taskTemplates'
import { highlightCodeBlocks } from '../utils/hl'
import { providerName } from '../utils/providers'
import { probeOllama } from '../utils/ollama'
import { copyText, downloadBlob, downloadMarkdown, printPdf } from '../utils/export'
import { downloadDocx, downloadXlsx } from '../utils/docgen'
import { downloadPptx } from '../utils/deck'
import { diffLines, diffStats, type DiffLine } from '../utils/diff'
import AgentActivity from './AgentActivity.vue'
import ThemeToggle from './ThemeToggle.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import MarkdownView from './MarkdownView.vue'
import PluginIcon from './plugin/PluginIcon.vue'

const chat = useChatStore()
const settings = useSettingsStore()
const toast = useToastStore()
const artifacts = useArtifactStore()
const workflows = useWorkflowStore()
const plugins = usePluginStore()
const input = ref('')
const scroller = ref<HTMLElement>()
const composerEl = ref<HTMLTextAreaElement>()
const downloadFor = ref<number | null>(null)
const pendingClear = ref(false)

/* ---- 参考来源（知识库溯源引用） ---- */
const SRC_PREVIEW = 3
/** 单条来源的原文展开状态：key = 消息下标:片段下标 */
const srcOpen = ref<Record<string, boolean>>({})
/** 是否展开全部来源（默认仅显示前 SRC_PREVIEW 条摘要） */
const srcAll = ref<Record<number, boolean>>({})
/** 旧会话持久化的 hits 可能是 number（仅数量），渲染前做类型守卫 */
function hitList(m: { hits?: number | RagHit[] }): RagHit[] {
  return Array.isArray(m.hits) ? m.hits : []
}
function hitCount(m: { hits?: number | RagHit[] }): number {
  return Array.isArray(m.hits) ? m.hits.length : typeof m.hits === 'number' ? m.hits : 0
}
function srcKey(i: number, hi: number) {
  return `${i}:${hi}`
}
function toggleSrc(i: number, hi: number) {
  const k = srcKey(i, hi)
  srcOpen.value[k] = !srcOpen.value[k]
}
/** 相关度百分比（重排合成分 ∈ [0,1]，越界时钳制） */
function hitPct(score: number) {
  return `${Math.round(Math.max(0, Math.min(1, score)) * 100)}%`
}
/** 片段摘要：压缩空白后取前 n 字 */
function hitPreview(text: string, n = 80) {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

/* ---- Token 用量徽章（助手消息 meta 行） ---- */
/** 徽章文案：如「≈1.2k tokens」；无用量时返回空。估算值加 ≈ 前缀 */
function usageLabel(m: { usage?: Usage }): string {
  const total = usageTotal(m.usage)
  if (!total) return ''
  return (m.usage!.estimated ? '≈' : '') + fmtTokens(total) + ' tokens'
}
/** 徽章悬浮说明 */
function usageTitle(m: { usage?: Usage }): string {
  if (!m.usage) return ''
  return m.usage.estimated
    ? 'Token 用量为估算值：流式响应未返回真实 usage，按字符数折算'
    : '本次消耗的 token 用量（模型返回的真实 usage）'
}

function confirmClear() {
  pendingClear.value = false
  chat.clearActive()
}

/* ---- 附件：图片、文本与 Office / PDF 文档 ---- */
const svg = (paths: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
const ICON_PAPERCLIP =
  '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>'
const ICON_MIC =
  '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>'
const ICON_PAUSE = '<line x1="9" y1="5" x2="9" y2="19"/><line x1="15" y1="5" x2="15" y2="19"/>'
const ICON_PLAY = '<polygon points="7 4 20 12 7 20 7 4"/>'
const ICON_STOP = '<rect x="6" y="6" width="12" height="12" rx="2"/>'
const ICON_FOLDER = '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>'

interface DocAttach { name: string; content: string; chars?: number; truncated?: boolean }
const images = ref<string[]>([])
const docs = ref<DocAttach[]>([])
/** 正在解析的附件名：解析完成前不允许发送，避免附件被漏掉 */
const reading = ref('')
const fileInput = ref<HTMLInputElement>()
const MAX_IMAGES = 4
const MAX_DOCS = 4
const MAX_IMG_BYTES = 4 * 1024 * 1024
const MAX_DOC_BYTES = 120 * 1024
const MAX_OFFICE_BYTES = 20 * 1024 * 1024
/** 单个附件注入上下文的字符上限：再长就该放进知识库检索，避免一次对话消耗过多 token */
const MAX_ATTACH_CHARS = 20000
const TEXT_EXTS = ['txt', 'md', 'markdown', 'csv', 'json', 'log', 'xml', 'html', 'htm', 'yaml', 'yml', 'ini', 'conf', 'js', 'ts', 'jsx', 'tsx', 'py', 'go', 'java', 'c', 'cpp', 'h', 'rs', 'sql', 'sh']
const OFFICE_EXTS = ['docx', 'doc', 'xlsx', 'xlsm', 'xls', 'pptx', 'ppt', 'pdf', 'rtf']

function pickFiles() {
  fileInput.value?.click()
}

/** 读取文件为 dataURL */
function readAsDataURL(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('读取失败')))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(f)
  })
}

/**
 * 大图等比压缩到最长边 1280px 并转 JPEG(0.85)：在清晰度与请求体积间折中，降低多图时的 token 成本；
 * GIF 会因此失去动画（转为静态首帧）。
 */
function compressImage(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const MAX = 1280
      const scale = Math.min(1, MAX / Math.max(img.width, img.height))
      const w = Math.max(1, Math.round(img.width * scale))
      const h = Math.max(1, Math.round(img.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
      resolve(canvas.toDataURL('image/jpeg', 0.85))
    }
    img.onerror = () => resolve(dataUrl)
    img.src = dataUrl
  })
}

/** 按模型名启发式判断是否可能支持视觉输入；仅用于提示，不阻断发送。 */
function looksVisionCapable(model: string): boolean {
  const m = model.toLowerCase()
  return /claude|gpt-4o|gpt-4\.1|gpt-4-turbo|o1|o3|omni|gemini|vision|vl|qvq|llava|minicpm-v|glm-4v|glm-4\.5v|internvl|doubao.*vision/.test(m)
}

/** 图片可能不被当前模型支持时给出提示（不阻断） */
function warnIfNoVision() {
  const cfg = settings.config
  if (!cfg) return
  const provider = chat.modelRoute === 'local' ? 'local' : chat.modelRoute === 'cloud' ? cfg.cloudProvider : cfg.cloudProvider
  const model = chat.modelRoute === 'local'
    ? cfg.localModel
    : chat.modelOverride || cfg.cloudModel
  if (provider !== 'local' && provider !== 'custom' && !looksVisionCapable(model || '')) {
    toast.error(`「${model}」可能不支持图片输入，建议在模型下拉中选择视觉模型（如 Claude / GPT-4o）`)
  }
}

/** 把解析结果加入附件列表；过长时截取前 MAX_ATTACH_CHARS 字并提示改用知识库。 */
function pushDoc(name: string, text: string) {
  if (docs.value.length >= MAX_DOCS) {
    toast.error(`最多附带 ${MAX_DOCS} 个文档`)
    return
  }
  const full = text.trim()
  if (!full) {
    toast.error(`「${name}」没有可读取的文字`)
    return
  }
  const truncated = full.length > MAX_ATTACH_CHARS
  docs.value.push({
    name,
    content: truncated ? full.slice(0, MAX_ATTACH_CHARS) : full,
    chars: full.length,
    truncated,
  })
  if (truncated) {
    toast.info(`「${name}」较长，已截取前 ${MAX_ATTACH_CHARS / 10000} 万字；完整内容可放进知识库检索`)
  }
}

async function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  for (const f of files) {
    const ext = f.name.split('.').pop()?.toLowerCase() ?? ''
    if (f.type.startsWith('image/')) {
      if (images.value.length >= MAX_IMAGES) {
        toast.error(`最多附带 ${MAX_IMAGES} 张图片`)
        continue
      }
      if (f.size > MAX_IMG_BYTES) {
        toast.error(`图片「${f.name}」超过 4MB，已跳过`)
        continue
      }
      try {
        const raw = await readAsDataURL(f)
        images.value.push(await compressImage(raw))
        warnIfNoVision()
      } catch {
        toast.error(`图片「${f.name}」读取失败`)
      }
    } else if (f.type.startsWith('text/') || TEXT_EXTS.includes(ext)) {
      if (f.size > MAX_DOC_BYTES) {
        toast.error(`文件「${f.name}」超过 120KB，已跳过`)
        continue
      }
      pushDoc(f.name, await f.text())
    } else if (OFFICE_EXTS.includes(ext)) {
      if (f.size > MAX_OFFICE_BYTES) {
        toast.error(`文件「${f.name}」超过 20MB，请拆分后再发送`)
        continue
      }
      reading.value = f.name
      try {
        if (ext === 'pdf') {
          // 按需加载 pdf.js：避免把 1MB+ 的解析器打进首屏
          const { extractPdfText } = await import('../utils/pdf')
          pushDoc(f.name, await extractPdfText(f))
        } else if (ext === 'xls') {
          // 旧版 Excel 由 SheetJS 解析（按需加载）
          const { extractXlsText } = await import('../utils/xls')
          pushDoc(f.name, await extractXlsText(await f.arrayBuffer()))
        } else if (ext === 'rtf') {
          // RTF 在前端解析（GBK 中文用浏览器原生 TextDecoder）
          const { extractRtfText } = await import('../utils/rtf')
          pushDoc(f.name, extractRtfText(await f.arrayBuffer()))
        } else if (ext === 'doc' || ext === 'ppt') {
          // 旧版 Word/PPT 由 Go 内核做二进制文本提取（尽力而为）
          const buf = new Uint8Array(await f.arrayBuffer())
          const { text } = await api.extractDoc(f.name, buf)
          pushDoc(f.name, text)
        } else {
          const buf = new Uint8Array(await f.arrayBuffer())
          const { text } = await api.extractDoc(f.name, buf)
          pushDoc(f.name, text)
        }
      } catch (err) {
        toast.error(`「${f.name}」解析失败：${(err as Error)?.message || String(err)}`)
      } finally {
        reading.value = ''
      }
    } else {
      toast.error(`暂不支持发送「${f.name}」，支持图片、文本与 Word/Excel/PPT/PDF/RTF 文档`)
    }
  }
}
function removeImage(i: number) {
  images.value.splice(i, 1)
}
function removeDoc(i: number) {
  docs.value.splice(i, 1)
}
/** 文本附件内容拼进上下文，随消息一并发给模型 */
function docContext(): string {
  if (!docs.value.length) return ''
  return '\n\n' + docs.value.map((d) => `【附件 · ${d.name}】\n${d.content}`).join('\n\n')
}

/* ---- 项目目录（桌面端）：指定当前会话的工作目录 ---- */
/** 只有桌面客户端能弹出原生目录选择框（浏览器端没有真实路径可用） */
const desktop = !!window.__tlHost?.available

async function pickWorkDir() {
  if (!window.__tlHost) return
  try {
    const res = await window.__tlHost.pickDir()
    if (res.canceled) return
    if (!res.ok || !res.path) {
      toast.error(res.error || '选择目录失败')
      return
    }
    chat.setWorkDir(res.path)
    toast.success('已设置项目目录')
  } catch (e) {
    toast.error('选择目录失败：' + ((e as Error)?.message || String(e)))
  }
}

/** 上下文压缩徽章文案：如「已压缩上下文 12.3k → 3.1k」 */
function compactLabel(m: { compacted?: { before: number; after: number } }): string {
  const c = m.compacted
  return c ? `已压缩上下文 ${fmtTokens(c.before)} → ${fmtTokens(c.after)}` : ''
}

/* ---- 模型选择 ---- */
const modelMenu = ref(false)
const cloudModels = ref<string[]>([])
const modelsLoading = ref(false)

const modelLabel = computed(() => {
  if (chat.modelRoute === 'local') return settings.config?.localModel || '本地模型'
  if (chat.modelRoute === 'cloud') return chat.modelOverride || settings.config?.cloudModel || '云端模型'
  return '自动路由'
})

function toggleModelMenu() {
  modelMenu.value = !modelMenu.value
  if (modelMenu.value && !cloudModels.value.length) void loadCloudModels()
}
async function loadCloudModels() {
  const cfg = settings.config
  if (!cfg?.cloudBaseUrl || !cfg.cloudApiKey) return
  modelsLoading.value = true
  try {
    cloudModels.value = await api.fetchModels(cfg.cloudBaseUrl, cfg.cloudApiKey, cfg.cloudProvider)
  } catch {
    cloudModels.value = []
  } finally {
    modelsLoading.value = false
  }
}
function pickModel(route: '' | 'local' | 'cloud', model = '') {
  chat.modelRoute = route
  chat.modelOverride = model
  modelMenu.value = false
  toast.success(route ? `已选择 ${modelLabel.value}` : '已恢复智能路由')
}

/* ---- 语音输入（Web Speech API） ---- */
const listening = ref(false)
let recognition: { start: () => void; stop: () => void; onresult: (ev: unknown) => void; onend: () => void; onerror: (ev: { error?: string }) => void } | null = null
const PLACEHOLDER = '输入指令，Enter 发送，Shift+Enter 换行…'

function setupVoice() {
  const SR = (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
    .SpeechRecognition || (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition
  if (!SR) return
  const rec = new SR() as {
    lang: string; continuous: boolean; interimResults: boolean
    start: () => void; stop: () => void
    onresult: (ev: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void
    onend: () => void
    onerror: (ev: { error?: string }) => void
  }
  rec.lang = 'zh-CN'
  rec.continuous = true
  rec.interimResults = true
  rec.onresult = (ev) => {
    let interim = ''
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i]
      if (r.isFinal) input.value += r[0].transcript
      else interim += r[0].transcript
    }
    if (interim) composerEl.value?.setAttribute('placeholder', `识别中：${interim}`)
  }
  rec.onend = () => {
    listening.value = false
    composerEl.value?.setAttribute('placeholder', PLACEHOLDER)
  }
  rec.onerror = (ev) => {
    listening.value = false
    if (ev.error && ev.error !== 'aborted') toast.error('语音识别失败：' + ev.error)
  }
  recognition = rec as typeof recognition
}
function toggleVoice() {
  if (!recognition) {
    toast.error('当前浏览器不支持语音输入，请使用 Chrome 或 Edge')
    return
  }
  if (listening.value) {
    recognition.stop()
    return
  }
  listening.value = true
  try {
    recognition.start()
  } catch {
    listening.value = false
  }
}
function openImage(img: string) {
  window.open(img)
}

interface QuoteRef {
  token: string
  index: number
  title: string
  content: string
}
const quotes = ref<QuoteRef[]>([])
let quoteSeq = 0
/** 距底部多少像素以内视为「已经在底部」 */
const BOTTOM_GAP = 48
/** 是否跟随到底部：用户没有主动上滚时保持跟随 */
const stick = ref(true)
/** 用户滚动意图的到期时间：滚轮 / 拖动滚动条 / 触摸 / 键盘操作后的一小段时间内，
 *  scroll 事件才按「用户在操作」处理；内容撑高、面板折叠等布局变化引发的事件一律忽略 */
let userUntil = 0
/** 指针是否按在列表上（按住滚动条拖动、拖选文字时的自动滚动） */
let pointerDown = false
/** 程序贴底后预期的 scrollTop：对应 scroll 事件到达时据此判定「这次滚动是我们自己做的」 */
let expectTop: number | null = null

function atBottom(el: HTMLElement) {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_GAP
}

/** 记录用户滚动意图；up 表示明确往上翻（滚轮上滚、PageUp 等），且列表确实还能上翻时立即停止跟随 */
function markUserScroll(up = false) {
  userUntil = performance.now() + 600
  const el = scroller.value
  if (up && el && el.scrollTop > 0) stick.value = false
}
function onWheel(e: WheelEvent) {
  if (e.ctrlKey) return // 缩放手势不算滚动
  markUserScroll(e.deltaY < 0)
}
function onPointerDown() {
  pointerDown = true
  markUserScroll()
}
function onPointerUp() {
  pointerDown = false
}
function onKeyScroll(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  const up = e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home' || (e.key === ' ' && e.shiftKey)
  markUserScroll(up)
}

function onScroll() {
  const el = scroller.value
  if (!el) return
  // 程序贴底引发的事件：派发前内容可能又长高了一截，不能按当前间距判成「用户已上滚」
  const programmatic = expectTop !== null && Math.abs(el.scrollTop - expectTop) < 2
  expectTop = null
  if (programmatic) return
  // 只有用户确实在操作滚动时才重新判定是否贴底：滚回底部即恢复跟随，拖上去即停止跟随
  if (pointerDown || performance.now() <= userUntil) stick.value = atBottom(el)
}

/**
 * 贴底：默认只在用户本来就停留在底部时跟随（stick），用户主动上滚后不再硬滚；
 * force 用于用户自己发送消息、切换会话等明确需要回到底部的场景。
 */
function scrollToBottom(force = false) {
  nextTick(() => {
    const el = scroller.value
    if (!el) return
    if (!force && !stick.value) return
    const before = el.scrollTop
    el.scrollTop = el.scrollHeight
    stick.value = true
    // scroll 事件是异步派发的：记下预期位置，事件到达时据此区分程序滚动与用户滚动；
    // 位置没变则不会派发事件，直接清空标记；超时兜底避免标记长期残留
    if (el.scrollTop !== before) {
      expectTop = el.scrollTop
      window.setTimeout(() => {
        expectTop = null
      }, 120)
    } else {
      expectTop = null
    }
  })
}

/** 消息与编排过程的可见内容签名：任何变化都可能撑高列表 */
function contentSignature(): string {
  return chat.messages
    .map((m) => {
      const o = m.orch
      if (!o) return `${m.content}${m.streaming ? 1 : 0}`
      const acts = o.activities
        .map((a) => `${a.id}${a.status}${a.detail ?? ''}${a.meta ?? ''}${(a.output ?? '').length}`)
        .join('')
      const steps = o.steps.map((s) => `${s.status}${(s.output ?? '').length}`).join('')
      return `${m.content}${m.streaming ? 1 : 0}${acts}${steps}${o.thinking ?? ''}${o.paused ? 1 : 0}`
    })
    .join('|')
}

function send() {
  const raw = input.value.trim()
  if (!raw || chat.sending || !settings.ready) return
  if (reading.value) {
    toast.info(`附件「${reading.value}」还在读取，请稍候再发送`)
    return
  }
  if (chat.deepMode && images.value.length) {
    toast.error('工作模式暂不支持图片附件，请切换到「对话」后发送')
    return
  }
  if (!cloudConfigured.value && !localAvailable.value && !checkingLocal.value) {
    toast.info('先配置一个模型再发送：可以用在线模型，也可以用本机的 Ollama。')
    settings.openSettings('cloud')
    return
  }
  const refs = quotes.value
    .filter((q) => raw.includes(q.token))
    .map((q) => ({ token: q.token, index: q.index }))
  const expanded = expandQuotes(raw) + docContext()
  input.value = ''
  quotes.value = []
  const imgs = images.value.slice()
  images.value = []
  docs.value = []
  // 用户自己发送的消息：无论当前滚动位置，都回到底部
  scrollToBottom(true)
  chat.send(raw, expanded, refs.length ? refs : undefined, imgs.length ? imgs : undefined)
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
}
// 新内容到达时：只有用户本来就停留在底部才自动贴底，上滚查看历史时不打断
watch(contentSignature, () => scrollToBottom())
watch(() => chat.activeId, () => {
  expectTop = null
  scrollToBottom(true)
})

/** 普通对话模式下，助手回复以 Markdown 渲染，流式时尾随光标 */
function assistantHtml(m: { content: string; streaming?: boolean }): string {
  return renderMarkdown(m.content, { codeTools: true }) + (m.streaming ? '<span class="cursor">▍</span>' : '')
}

/** 用首行作为导出文件名。 */
function messageTitle(content: string): string {
  const first = content.trim().split('\n').find((l) => l.trim()) || '天灵回复'
  return first.replace(/^#+\s*/, '').replace(/[*`>]/g, '').trim().slice(0, 40) || '天灵回复'
}

function quoteMsg(i: number) {
  const m = chat.messages[i]
  if (!m?.content) return
  const existing = quotes.value.find((q) => q.index === i && q.content === m.content)
  const token = existing?.token ?? `#q${++quoteSeq}`
  if (!existing) {
    quotes.value.push({ token, index: i, title: messageTitle(m.content), content: m.content })
  }
  if (!input.value.includes(token)) {
    input.value = input.value.trim() ? `${input.value.trim()} ${token}` : token
  }
  nextTick(() => composerEl.value?.focus())
}

function removeQuote(token: string) {
  quotes.value = quotes.value.filter((q) => q.token !== token)
  input.value = input.value.split(token).join('').replace(/\s{2,}/g, ' ').trim()
}

/** 发送时把正文中的 #qN 标记展开为引用原文（Markdown 引用块）；未出现的 token 不处理。 */
function expandQuotes(text: string): string {
  let out = text
  for (const q of quotes.value) {
    if (!out.includes(q.token)) continue
    const block = `\n\n> 【引用 ${q.token} · ${q.title}】\n> ${q.content.replace(/\n/g, '\n> ')}\n`
    out = out.replace(q.token, block)
  }
  return out
}

/** 点击引用标记，滚动并高亮对应的回复卡片。 */
function locateQuote(index: number) {
  const el = scroller.value?.querySelector(`[data-msg-index="${index}"]`) as HTMLElement | null
  if (!el) return
  // 用户主动回看历史消息：之后的流式输出不再把他拽回底部
  stick.value = false
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.add('flash')
  window.setTimeout(() => el.classList.remove('flash'), 1200)
}

/** 把用户消息里的 #qN 标记渲染为可点击链接。 */
function messageParts(m: { content: string; quoteRefs?: { token: string; index: number }[] }) {
  type Part = { text?: string; token?: string; index?: number }
  if (!m.quoteRefs?.length) return [{ text: m.content }] as Part[]
  const refMap = new Map(m.quoteRefs.map((r) => [r.token, r.index]))
  const pattern = m.quoteRefs
    .map((r) => r.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const re = new RegExp(`(${pattern})`, 'g')
  return m.content
    .split(re)
    .filter(Boolean)
    .map<Part>((seg) => (refMap.has(seg) ? { token: seg, index: refMap.get(seg) } : { text: seg }))
}

async function copyMsg(i: number) {
  const m = chat.messages[i]
  if (!m?.content) return
  const ok = await copyText(m.content)
  if (ok) toast.success('已复制 Markdown')
  else toast.error('复制失败，请手动选择文本')
}

async function downloadMsg(i: number, kind: 'md' | 'docx' | 'xlsx' | 'pptx' | 'pdf') {
  const m = chat.messages[i]
  if (!m?.content) return
  downloadFor.value = null
  const title = messageTitle(m.content)
  const html = renderMarkdown(m.content)
  if (kind === 'md') {
    downloadMarkdown(title, m.content)
    toast.success('已下载 Markdown')
  } else if (kind === 'docx') {
    try {
      await downloadDocx(title, m.content)
      toast.success('已下载 Word 文档')
    } catch (e) {
      toast.error('Word 导出失败：' + ((e as Error).message || String(e)))
    }
  } else if (kind === 'xlsx') {
    try {
      await downloadXlsx(title, m.content)
      toast.success('已下载 Excel 表格')
    } catch (e) {
      toast.error('Excel 导出失败：' + ((e as Error).message || String(e)))
    }
  } else if (kind === 'pptx') {
    try {
      await downloadPptx(title, m.content)
      toast.success('已下载 PowerPoint 演示文稿')
    } catch (e) {
      toast.error('PowerPoint 导出失败：' + ((e as Error).message || String(e)))
    }
  } else if (!printPdf(title, html)) {
    toast.error('无法打开打印窗口，请检查浏览器弹窗权限')
  }
}

function closeDownloadMenu() {
  downloadFor.value = null
  modelMenu.value = false
}
let offInsertText: (() => void) | null = null
/** 列表可视高度变化（窗口缩放、输入框长高）时，仍贴底就继续贴底 */
let scrollerRO: ResizeObserver | undefined
onMounted(() => {
  document.addEventListener('click', closeDownloadMenu)
  setupVoice()
  void detectLocal()
  // 插件 chat.insert / insertText 动作写入输入框（submit 时直接发送）
  offInsertText = onInsertText((text, submit) => {
    input.value = text
    if (submit) send()
  })
  scrollerRO = new ResizeObserver(() => scrollToBottom())
  if (scroller.value) scrollerRO.observe(scroller.value)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', closeDownloadMenu)
  clearTimeout(hlTimer)
  recognition?.stop()
  scrollerRO?.disconnect()
  scrollerRO = undefined
  offInsertText?.()
  offInsertText = null
})
// 生成结束后元信息行（来源/工作记录按钮）才渲染，补一次贴底（仍遵循「在底部才跟随」）
watch(
  () => chat.sending,
  (sending) => {
    if (!sending) scrollToBottom()
  },
)

/** 点击场景模板：填入输入框并把光标放到末尾，不自动发送。 */
function useExample(q: string) {
  input.value = q
  nextTick(() => {
    const el = composerEl.value
    if (!el) return
    el.focus()
    el.setSelectionRange(q.length, q.length)
  })
}

/* ---- 首次上手：没有在线 Key 时，静默探测本机 Ollama（只访问本地接口，不消耗 token） ---- */
const cloudConfigured = computed(() => !!settings.config?.cloudApiKey?.trim())
const localAvailable = ref(false)
/** Ollama 能连上，但可能还没有拉取任何模型 */
const localReachable = ref(false)
const checkingLocal = ref(false)
const needsSetup = computed(() => !cloudConfigured.value && !localAvailable.value)
async function detectLocal() {
  const base = settings.config?.localBaseUrl
  if (!base || cloudConfigured.value) {
    localAvailable.value = false
    localReachable.value = false
    return
  }
  checkingLocal.value = true
  try {
    localAvailable.value = (await probeOllama(base, 2000)).length > 0
    localReachable.value = true
  } catch {
    localAvailable.value = false
    localReachable.value = false
  } finally {
    checkingLocal.value = false
  }
}
function openSetup(tab: 'cloud' | 'local') {
  settings.openSettings(tab)
}
watch(
  () => [settings.config?.cloudApiKey, settings.config?.localBaseUrl],
  () => void detectLocal(),
)
function providerLabel(p?: string) {
  if (p === 'ollama') return '本地 Ollama'
  if (p === 'deepseek') return `${providerName(settings.config?.cloudProvider)} · 云端`
  return p || '未知'
}
function openArtifact(title?: string, content?: string) {
  if (!content) return
  artifacts.add(title || '未命名文档', content)
}

/* ---- 沙箱产物查看 / 下载 ---- */
const fileView = ref<{ path: string; content: string } | null>(null)

async function readSandboxFile(path: string): Promise<string | null> {
  try {
    const r = await api.sandboxRead(path)
    if (r.error) {
      toast.error(r.error)
      return null
    }
    return r.content ?? ''
  } catch (e) {
    toast.error((e as Error).message || String(e))
    return null
  }
}
async function openFile(path: string) {
  const content = await readSandboxFile(path)
  if (content === null) return
  fileView.value = { path, content }
}
async function downloadFile(path: string) {
  const content = await readSandboxFile(path)
  if (content === null) return
  const name = path.split('/').pop() || 'download.txt'
  downloadBlob(name, new Blob([content], { type: 'text/plain;charset=utf-8' }))
  toast.success(`已下载 ${name}`)
}

/* ---- 沙箱文件在线编辑 / 版本历史 ---- */
const fvEditing = ref(false)
const fvDraft = ref('')
const fvSaving = ref(false)
const fvVersionsOpen = ref(false)
const fvLoadingVersions = ref(false)
const fvVersions = ref<SandboxVersion[]>([])
const fvPreviewIndex = ref<number | null>(null)
const fvPreviewContent = ref('')
const fvRestoring = ref(false)

function closeFileView() {
  fileView.value = null
  fvEditing.value = false
  fvVersionsOpen.value = false
  exitPreview()
  exitDiff()
}

/** 保存/回滚后重新读取当前内容刷新弹窗 */
async function refreshFileView() {
  if (!fileView.value) return
  const content = await readSandboxFile(fileView.value.path)
  if (content !== null) fileView.value = { ...fileView.value, content }
}

function startEdit() {
  if (!fileView.value) return
  fvVersionsOpen.value = false
  exitPreview()
  exitDiff()
  fvDraft.value = fileView.value.content
  fvEditing.value = true
}

function cancelEdit() {
  fvEditing.value = false
}

async function saveEdit() {
  if (!fileView.value || fvSaving.value) return
  fvSaving.value = true
  try {
    const r = await api.sandboxWrite(fileView.value.path, fvDraft.value)
    if (!r.ok || r.error) {
      toast.error(r.error || '保存失败')
      return
    }
    toast.success('已保存并生成快照')
    fvEditing.value = false
    refreshFileView()
  } catch (e) {
    toast.error((e as Error).message || String(e))
  } finally {
    fvSaving.value = false
  }
}

async function openVersions() {
  if (!fileView.value) return
  fvEditing.value = false
  exitPreview()
  exitDiff()
  fvVersionsOpen.value = true
  fvLoadingVersions.value = true
  fvVersions.value = []
  try {
    const r = await api.sandboxVersions(fileView.value.path)
    if (r.error) {
      toast.error(r.error)
      return
    }
    fvVersions.value = r.versions || []
  } catch (e) {
    toast.error((e as Error).message || String(e))
  } finally {
    fvLoadingVersions.value = false
  }
}

function closeVersions() {
  fvVersionsOpen.value = false
  exitPreview()
  exitDiff()
}

function exitPreview() {
  fvPreviewIndex.value = null
  fvPreviewContent.value = ''
}

async function previewVersion(v: SandboxVersion) {
  if (!fileView.value) return
  try {
    const r = await api.sandboxReadVersion(fileView.value.path, v.index)
    if (r.error) {
      toast.error(r.error)
      return
    }
    exitDiff()
    fvPreviewIndex.value = v.index
    fvPreviewContent.value = r.content ?? ''
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

/* ---- 版本对比（行级 diff，与内容预览互斥） ---- */
const fvDiff = ref<{ label: string; index: number; lines: DiffLine[]; added: number; removed: number } | null>(null)

/** 对比视图渲染行：带新旧行号（null 表示该侧无对应行，不展示） */
const fvDiffRows = computed(() => {
  const d = fvDiff.value
  if (!d) return []
  let oldNo = 0
  let newNo = 0
  return d.lines.map((l) =>
    l.type === 'del'
      ? { type: l.type, text: l.text, oldNo: ++oldNo, newNo: null as number | null }
      : l.type === 'add'
        ? { type: l.type, text: l.text, oldNo: null as number | null, newNo: ++newNo }
        : { type: l.type, text: l.text, oldNo: ++oldNo, newNo: ++newNo },
  )
})

function exitDiff() {
  fvDiff.value = null
}

/** 该快照是否处于对比/预览高亮 */
function verActive(v: SandboxVersion): boolean {
  return fvPreviewIndex.value === v.index || fvDiff.value?.index === v.index
}

/** 是否存在更早的相邻快照（index+1），决定「与上一版本对比」按钮是否显示 */
function hasOlder(v: SandboxVersion): boolean {
  return fvVersions.value.some((x) => x.index === v.index + 1)
}

/**
 * 对比历史快照与当前内容：diffLines(快照, 当前内容)，a 侧为旧快照、b 侧为当前内容；
 * 当前内容实时重读以避开弹窗内的旧缓存。
 */
async function compareVersionToCurrent(v: SandboxVersion) {
  if (!fileView.value) return
  try {
    const r = await api.sandboxReadVersion(fileView.value.path, v.index)
    if (r.error) {
      toast.error(r.error)
      return
    }
    const current = await readSandboxFile(fileView.value.path)
    if (current === null) return
    const lines = diffLines(r.content ?? '', current)
    const { added, removed } = diffStats(lines)
    exitPreview()
    fvDiff.value = { label: `版本 #${v.index} → 当前内容`, index: v.index, lines, added, removed }
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

/** 对比相邻快照：index+1 为旧（a 侧）、index 为新（b 侧），即 diffLines(旧, 新)。 */
async function compareVersionToPrev(v: SandboxVersion) {
  if (!fileView.value) return
  const prev = fvVersions.value.find((x) => x.index === v.index + 1)
  if (!prev) return
  try {
    const [rn, ro] = await Promise.all([
      api.sandboxReadVersion(fileView.value.path, v.index),
      api.sandboxReadVersion(fileView.value.path, prev.index),
    ])
    if (rn.error) {
      toast.error(rn.error)
      return
    }
    if (ro.error) {
      toast.error(ro.error)
      return
    }
    const lines = diffLines(ro.content ?? '', rn.content ?? '')
    const { added, removed } = diffStats(lines)
    exitPreview()
    fvDiff.value = { label: `版本 #${prev.index} → #${v.index}`, index: v.index, lines, added, removed }
  } catch (e) {
    toast.error((e as Error).message || String(e))
  }
}

async function restoreVersion(v: SandboxVersion) {
  if (!fileView.value || fvRestoring.value) return
  fvRestoring.value = true
  try {
    const r = await api.sandboxRestore(fileView.value.path, v.index)
    if (!r.ok || r.error) {
      toast.error(r.error || '回滚失败')
      return
    }
    toast.success(`已回滚到版本 #${v.index}`)
    closeVersions()
    refreshFileView()
  } catch (e) {
    toast.error((e as Error).message || String(e))
  } finally {
    fvRestoring.value = false
  }
}

/* ---- 代码块：复制 / 右侧文档预览 ---- */
const codePreview = ref<{ lang: string; code: string } | null>(null)

const CODE_EXT: Record<string, string> = {
  javascript: 'js', js: 'js', typescript: 'ts', ts: 'ts', jsx: 'jsx', tsx: 'tsx',
  python: 'py', py: 'py', go: 'go', golang: 'go', java: 'java', rust: 'rs',
  c: 'c', cpp: 'cpp', csharp: 'cs', cs: 'cs', php: 'php', ruby: 'rb',
  html: 'html', xml: 'xml', css: 'css', scss: 'scss', json: 'json',
  yaml: 'yml', yml: 'yml', toml: 'toml', sql: 'sql', bash: 'sh', sh: 'sh',
  shell: 'sh', powershell: 'ps1', md: 'md', markdown: 'md', txt: 'txt',
}

function onMdClick(e: MouseEvent) {
  const btn = (e.target as HTMLElement).closest('[data-code-action]') as HTMLElement | null
  if (!btn) return
  const block = btn.closest('.code-block') as HTMLElement | null
  const codeEl = block?.querySelector('pre code') as HTMLElement | null
  if (!codeEl) return
  const code = codeEl.textContent ?? ''
  const lang = block?.dataset.lang || ''
  if (btn.dataset.codeAction === 'copy') {
    void copyText(code).then((ok) => (ok ? toast.success('已复制代码') : toast.error('复制失败，请手动选择')))
  } else if (btn.dataset.codeAction === 'preview') {
    codePreview.value = { lang, code }
  }
}

/** HTML 代码用沙箱 iframe 渲染预览（仅此一种语言提供预览） */
const isHtmlPreview = computed(() => /^(html|htm)$/i.test(codePreview.value?.lang || ''))

/* ---- 代码块语法高亮：消息渲染完成后的 DOM 后处理 ----
   renderMarkdown 是同步渲染，高亮作为增强步骤在 DOM 更新后执行；
   防抖 200ms 收敛流式期间的频繁重渲染（光标间隔内触发，最终由 sending 结束补一次）；
   已高亮的元素标记 data-hl，重复调用自动跳过。 */
let hlTimer: ReturnType<typeof setTimeout> | undefined
function scheduleHighlight() {
  clearTimeout(hlTimer)
  hlTimer = setTimeout(() => {
    void nextTick(() => {
      const root = scroller.value
      if (root) void highlightCodeBlocks(root)
    })
  }, 200)
}
watch(
  () => chat.messages.map((m) => m.content + (m.orch?.steps.map((s) => s.output).join('') ?? '')).join(''),
  scheduleHighlight,
)
watch(() => chat.activeId, scheduleHighlight)
watch(
  () => chat.sending,
  (sending) => {
    if (!sending) scheduleHighlight()
  },
)

function downloadCode() {
  const p = codePreview.value
  if (!p) return
  const ext = CODE_EXT[p.lang.toLowerCase()] || 'txt'
  downloadBlob(`代码片段.${ext}`, new Blob([p.code], { type: 'text/plain;charset=utf-8' }))
  toast.success('已下载代码')
}
async function copyPreviewCode() {
  if (!codePreview.value) return
  const ok = await copyText(codePreview.value.code)
  if (ok) toast.success('已复制代码')
  else toast.error('复制失败，请手动选择')
}
function savePlain(i: number) {
  const m = chat.messages[i]
  if (m?.content) artifacts.add(m.content.slice(0, 20), m.content)
  toast.success('已保存到工作记录')
}

/* ---- 工作流：另存与一键重跑 ---- */
const wfOpen = ref(false)
const wfSaveFor = ref<number | null>(null)
const wfName = ref('')

/** 找到某条助手回复对应的用户任务原文 */
function taskFor(i: number): string {
  for (let j = i; j >= 0; j--) {
    const m = chat.messages[j]
    if (m?.role === 'user' && m.content) return m.content
  }
  return ''
}

function openWorkflows() {
  wfOpen.value = true
  void workflows.load()
}
function startSaveWorkflow(i: number) {
  const task = taskFor(i)
  if (!task) {
    toast.error('未找到该任务原文，无法保存工作流')
    return
  }
  wfSaveFor.value = i
  wfName.value = messageTitle(task)
}
function confirmSaveWorkflow() {
  if (wfSaveFor.value === null) return
  const task = taskFor(wfSaveFor.value)
  if (!task) return
  workflows.add(wfName.value, task)
  wfSaveFor.value = null
  toast.success('已保存为工作流，可在「工作流」中一键重跑')
}
function runWorkflow(w: { id: string; task: string; name: string }) {
  if (chat.sending) {
    toast.error('当前有任务进行中，请稍后再运行')
    return
  }
  wfOpen.value = false
  chat.deepMode = true
  workflows.touch(w.id)
  chat.send(w.task)
}
function removeWorkflow(w: { id: string; name: string }) {
  workflows.remove(w.id)
  toast.success(`已删除工作流「${w.name}」`)
}
function fmtTime(iso: string) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString()
}
</script>

<template>
  <section class="chat">
    <header class="chat-head">
      <div class="mode-tabs" role="tablist" aria-label="模式切换">
        <button
          type="button"
          role="tab"
          :aria-selected="!chat.deepMode"
          :class="['mode-tab', { on: !chat.deepMode }]"
          @click="chat.deepMode = false"
        >对话</button>
        <button
          type="button"
          role="tab"
          :aria-selected="chat.deepMode"
          :class="['mode-tab', { on: chat.deepMode }]"
          @click="chat.deepMode = true"
        >工作</button>
      </div>
      <span class="spacer" />
      <button v-if="chat.deepMode" class="ghost" @click="openWorkflows">工作流</button>
      <button class="ghost" @click="artifacts.visible ? artifacts.close() : (artifacts.openId = artifacts.items[0]?.id ?? '', artifacts.visible = true)">
        工作记录
      </button>
      <button v-if="chat.messages.length" class="ghost" @click="pendingClear = true">清空会话</button>
      <ThemeToggle />
    </header>

    <div
      ref="scroller"
      class="msgs"
      @scroll="onScroll"
      @wheel.passive="onWheel"
      @pointerdown="onPointerDown"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @pointerleave="onPointerUp"
      @keydown="onKeyScroll"
    >
      <div v-if="!chat.messages.length" class="hero rise-in">
        <img class="hero-logo" src="/color-logo.png" alt="" aria-hidden="true" />
        <h1 class="hero-title display">
          <template v-if="!chat.deepMode">你好，我是<span class="seal-text">{{ FULL_NAME }}</span></template>
          <template v-else>工作模式<span class="seal-text">已就绪</span></template>
        </h1>
        <p class="hero-sub">
          <template v-if="chat.deepMode">复杂任务自动拆解为 Planner 规划 → Worker 执行 → Critic 评审修订；简单提问会直接回答，不走流程。</template>
          <template v-else>文档与数据留在本机，可以问我，也可以让我直接动手。</template>
        </p>

        <div v-if="needsSetup && !checkingLocal" class="setup-card rise-in">
          <p class="setup-title">先选一个模型，就能开始</p>
          <p class="setup-desc">二选一即可，配置只保存在本机。</p>
          <div class="setup-actions">
            <button type="button" class="primary" @click="openSetup('cloud')">用在线模型（推荐）</button>
            <button type="button" class="ghost" @click="openSetup('local')">用本机模型（免费）</button>
          </div>
          <p class="setup-note">
            <template v-if="localReachable">检测到 Ollama，但还没有模型：先在终端执行 ollama pull qwen2.5:7b，或改用在线模型。</template>
            <template v-else>在线模型需要自备 API Key；不想申请 Key，装个 Ollama 即可。</template>
          </p>
        </div>
        <p v-else-if="localAvailable && !cloudConfigured" class="setup-ok">已检测到本机 Ollama，可以直接开始。</p>

        <div class="templates">
          <button
            v-for="(t, i) in (chat.deepMode ? DEEP_TEMPLATES : CHAT_TEMPLATES)"
            :key="t.title"
            type="button"
            class="template rise-in"
            :style="{ animationDelay: 60 + i * 60 + 'ms' }"
            @click="useExample(t.prompt)"
          >
            <span class="tpl-title">{{ t.title }}</span>
            <span class="tpl-desc">{{ t.desc }}</span>
          </button>
        </div>
      </div>

      <div
        v-for="(m, i) in chat.messages"
        :key="i"
        :data-msg-index="i"
        class="msg rise-in"
        :class="m.role"
      >
        <div class="bubble">
          <div v-if="m.images?.length" class="msg-images">
            <img v-for="(img, ii) in m.images" :key="ii" :src="img" alt="附件图片" title="点击放大" @click="openImage(img)" />
          </div>
          <AgentActivity
            v-if="m.orch && m.orch.activities?.length"
            :orch="m.orch"
            :rerunning="chat.rerunRunning"
            @rerun="(idx) => chat.rerunStep(m, idx)"
          />
          <div
            v-if="m.orch && m.orch.steps.length && m.content"
            class="text md-body"
            v-html="renderMarkdown(m.content, { codeTools: true })"
            @click="onMdClick"
          />
          <div v-else-if="m.orch && !m.streaming" class="text o-wait">
            任务已执行完成，但模型未返回可展示的文本结果；可展开上方「执行过程」查看各步骤产出。
          </div>
          <div v-else-if="m.orch && m.streaming" class="text o-wait">
            多智能体正在规划任务<span class="cursor">▍</span>
          </div>
          <div v-else-if="m.role === 'assistant'" class="text md-body" v-html="assistantHtml(m)" @click="onMdClick" />
          <div v-else class="text">
            <template v-for="(part, pi) in messageParts(m)" :key="pi">
              <a v-if="part.token" class="msg-ref" @click="locateQuote(part.index ?? 0)">{{ part.token }}</a>
              <template v-else>{{ part.text }}</template>
            </template>
          </div>
          <div v-if="m.role === 'assistant' && !m.streaming && m.route" class="meta">
            <span class="badge brand">{{ providerLabel(m.route.provider) }}</span>
            <span class="badge" :title="m.route.reason">{{ m.route.reason }}</span>
            <span v-if="hitCount(m)" class="badge jade">引用 {{ hitCount(m) }} 条知识库片段</span>
            <span v-if="usageLabel(m)" class="badge tokens" :title="usageTitle(m)">{{ usageLabel(m) }}</span>
            <span
              v-if="m.compacted"
              class="badge"
              title="本轮发送前已把较早的对话自动压成摘要；界面里的历史消息不受影响"
              >{{ compactLabel(m) }}</span
            >
          </div>
          <div v-if="m.role === 'assistant' && !m.streaming && hitList(m).length" class="sources">
            <div class="sources-head">参考来源 · {{ m.hits!.length }} 条知识库片段</div>
            <div
              v-for="(h, hi) in srcAll[i] ? hitList(m) : hitList(m).slice(0, SRC_PREVIEW)"
              :key="h.chunk.id + ':' + hi"
              class="source-item"
              :class="{ open: srcOpen[srcKey(i, hi)] }"
              @click="toggleSrc(i, hi)"
            >
              <div class="source-row">
                <span class="source-idx">{{ hi + 1 }}</span>
                <span class="source-doc" :title="h.doc || h.chunk.docId">{{ h.doc || h.chunk.docId }}</span>
                <span v-if="locatorLabel(h.chunk.text)" class="source-loc">{{ locatorLabel(h.chunk.text) }}</span>
                <span class="source-score">{{ hitPct(h.score) }}</span>
                <span class="source-snippet">{{ hitPreview(h.chunk.text) }}</span>
                <span class="source-arrow">{{ srcOpen[srcKey(i, hi)] ? '▾' : '▸' }}</span>
              </div>
              <pre v-if="srcOpen[srcKey(i, hi)]" class="source-full" @click.stop>{{ h.chunk.text }}</pre>
            </div>
            <button
              v-if="hitList(m).length > SRC_PREVIEW"
              class="ghost card-btn sources-more"
              @click="srcAll[i] = !srcAll[i]"
            >
              {{ srcAll[i] ? '收起来源' : `展开全部 ${m.hits!.length} 条来源` }}
            </button>
          </div>
          <div v-if="m.orch?.artifact?.content && !m.streaming" class="meta">
            <span v-if="usageLabel(m)" class="badge tokens" :title="usageTitle(m)">{{ usageLabel(m) }}</span>
            <button class="artifact-card" @click="openArtifact(m.orch?.artifact?.title, m.orch?.artifact?.content)">
              {{ m.orch?.artifact?.title || '最终成果' }} · 打开工作记录
            </button>
            <button class="ghost card-btn" @click="startSaveWorkflow(i)">另存为工作流</button>
          </div>
          <div v-if="m.files?.length && !m.streaming" class="files">
            <div class="files-head">本次在沙箱生成 {{ m.files.length }} 个文件</div>
            <div v-for="f in m.files" :key="f" class="file-row">
              <span class="file-path" :title="f">{{ f }}</span>
              <button class="ghost act-btn" @click="openFile(f)">查看</button>
              <button class="ghost act-btn" @click="downloadFile(f)">下载</button>
            </div>
          </div>
          <div v-else-if="m.role === 'assistant' && !m.streaming && !m.orch && m.content && !m.failed" class="meta">
            <button class="ghost card-btn" @click="savePlain(i)">转为工作记录</button>
          </div>
          <div v-if="m.role === 'assistant' && !m.streaming && m.content && !m.failed" class="actions">
            <button class="ghost act-btn" @click="quoteMsg(i)">引用</button>
            <button class="ghost act-btn" @click="copyMsg(i)">复制</button>
            <span class="dl-wrap">
              <button
                class="ghost act-btn"
                @click.stop="downloadFor = downloadFor === i ? null : i"
              >
                下载 ▾
              </button>
              <div v-if="downloadFor === i" class="dl-menu" @click.stop>
                <button @click="downloadMsg(i, 'md')">Markdown (.md)</button>
                <button @click="downloadMsg(i, 'docx')">Word (.docx)</button>
                <button @click="downloadMsg(i, 'xlsx')">Excel (.xlsx)</button>
                <button @click="downloadMsg(i, 'pptx')">PowerPoint (.pptx)</button>
                <button @click="downloadMsg(i, 'pdf')">PDF（打印）</button>
              </div>
            </span>
            <button
              v-for="a in plugins.messageActions"
              :key="`${a.pluginId}:${a.id}`"
              class="ghost act-btn"
              :title="a.label || '插件动作'"
              @click="executePluginAction(a.pluginId, a.action, { message: m.content })"
            >
              <PluginIcon v-if="a.icon" class="act-ico" :name="a.icon" :size="13" />
              {{ a.label || '插件动作' }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <footer class="composer">
      <div class="composer-box">
        <div v-if="quotes.length" class="quote-bar">
          <button
            v-for="q in quotes"
            :key="q.token"
            type="button"
            class="quote-chip"
            :title="q.title"
            @click="locateQuote(q.index)"
          >
            <span class="quote-token">{{ q.token }}</span>
            <span class="quote-title">{{ q.title }}</span>
            <span class="quote-x" @click.stop="removeQuote(q.token)">✕</span>
          </button>
        </div>
        <div v-if="images.length || docs.length || reading" class="attach-bar">
          <span v-for="(img, i) in images" :key="`img-${i}`" class="img-chip">
            <img :src="img" alt="待发送图片" />
            <button type="button" class="chip-x" title="移除" @click="removeImage(i)">✕</button>
          </span>
          <span
            v-for="(d, i) in docs"
            :key="`doc-${i}`"
            class="doc-chip"
            :title="`${d.name}${d.chars ? ` · ${d.chars} 字` : ''}${d.truncated ? `（已截取前 ${MAX_ATTACH_CHARS / 10000} 万字）` : ''}`"
          >
            <span class="doc-name">{{ d.name }}</span>
            <span v-if="d.truncated" class="doc-note">节选</span>
            <button type="button" class="chip-x" title="移除" @click="removeDoc(i)">✕</button>
          </span>
          <span v-if="reading" class="doc-chip reading">正在读取 {{ reading }}…</span>
        </div>
        <div v-if="chat.active?.workDir" class="workdir-bar">
          <span class="workdir-ico" v-html="svg(ICON_FOLDER)" />
          <span class="workdir-path" :title="chat.active.workDir">项目目录：{{ chat.active.workDir }}</span>
          <button type="button" class="workdir-x" title="清除项目目录" @click="chat.setWorkDir('')">✕</button>
        </div>
        <textarea
          ref="composerEl"
          v-model="input"
          rows="3"
          :placeholder="chat.deepMode ? '描述一个任务，简单提问直接回答，复杂任务将规划协作完成…' : '输入指令，Enter 发送，Shift+Enter 换行…'"
          :disabled="chat.sending || !settings.ready"
          @keydown="onKeydown"
        />
        <div class="composer-bar">
          <div class="tools">
            <button class="tool" type="button" title="发送文件或图片" @click="pickFiles">
              <span class="tool-ico" v-html="svg(ICON_PAPERCLIP)" />
            </button>
            <button :class="['tool', { on: listening }]" type="button" :title="listening ? '停止语音输入' : '语音输入'" @click="toggleVoice">
              <span class="tool-ico" v-html="svg(ICON_MIC)" />
            </button>
            <button
              v-if="desktop"
              :class="['tool', { set: !!chat.active?.workDir }]"
              type="button"
              :title="chat.active?.workDir ? `项目目录：${chat.active.workDir}` : '选择项目目录（指定当前会话的工作目录）'"
              @click="pickWorkDir"
            >
              <span class="tool-ico" v-html="svg(ICON_FOLDER)" />
            </button>
            <button
              v-if="chat.deepMode"
              :class="['tool plan-toggle', { on: chat.reviewPlan }]"
              type="button"
              title="规划完成后暂停，等待你确认或修改计划"
              @click="chat.setReviewPlan(!chat.reviewPlan)"
            >
              <span class="plan-dot" />确认计划
            </button>
            <div class="model-wrap">
              <button class="tool model-btn" type="button" title="选择推理模型" @click.stop="toggleModelMenu">
                {{ modelLabel }}
                <span class="caret">▾</span>
              </button>
              <div v-if="modelMenu" class="model-menu" @click.stop>
                <button type="button" :class="{ on: !chat.modelRoute }" @click="pickModel('')">自动（智能路由）</button>
                <button type="button" :class="{ on: chat.modelRoute === 'local' }" @click="pickModel('local')">
                  {{ settings.config?.localModel || '本地模型' }} · 本地
                </button>
                <button type="button" :class="{ on: chat.modelRoute === 'cloud' && !chat.modelOverride }" @click="pickModel('cloud')">
                  {{ settings.config?.cloudModel || '云端模型' }} · 云端
                </button>
                <template v-if="cloudModels.length">
                  <div class="menu-cap">云端可用模型（{{ cloudModels.length }}）</div>
                  <button
                    v-for="m in cloudModels"
                    :key="m"
                    type="button"
                    :class="{ on: chat.modelRoute === 'cloud' && chat.modelOverride === m }"
                    @click="pickModel('cloud', m)"
                  >
                    {{ m }}
                  </button>
                </template>
                <div v-else-if="modelsLoading" class="menu-cap">模型列表加载中…</div>
              </div>
            </div>
            <input ref="fileInput" type="file" multiple hidden
                   accept="image/*,.txt,.md,.markdown,.csv,.json,.log,.xml,.html,.htm,.yaml,.yml,.ini,.conf,.js,.ts,.jsx,.tsx,.py,.go,.java,.c,.cpp,.h,.rs,.sql,.sh,.docx,.doc,.xlsx,.xlsm,.xls,.pptx,.ppt,.pdf,.rtf"
                   @change="onFiles" />
            <button
              v-for="a in plugins.composerActions"
              :key="`${a.pluginId}:${a.id}`"
              class="tool"
              type="button"
              :title="a.label"
              @click="executePluginAction(a.pluginId, a.action)"
            >
              <span class="tool-ico"><PluginIcon :name="a.icon" :size="16" /></span>
              <span class="tool-label">{{ a.label }}</span>
            </button>
          </div>
          <div v-if="chat.deepRunning || chat.sending" class="run-actions">
            <button
              v-if="chat.deepRunning && !chat.deepPaused"
              class="icon-act"
              type="button"
              title="暂停"
              aria-label="暂停"
              @click="chat.pauseDeep()"
            >
              <span class="tool-ico" v-html="svg(ICON_PAUSE)" />
            </button>
            <button
              v-else-if="chat.deepRunning && chat.deepPaused"
              class="icon-act"
              type="button"
              title="继续"
              aria-label="继续"
              @click="chat.resumeDeep()"
            >
              <span class="tool-ico" v-html="svg(ICON_PLAY)" />
            </button>
            <button
              class="icon-act stop"
              type="button"
              :title="chat.deepMode ? '停止组织' : '停止生成'"
              :aria-label="chat.deepMode ? '停止组织' : '停止生成'"
              @click="chat.stop()"
            >
              <span class="tool-ico" v-html="svg(ICON_STOP)" />
            </button>
          </div>
          <button class="primary" :disabled="chat.sending || !input.trim() || !settings.ready" @click="send">
            {{ chat.sending ? '生成中…' : chat.deepMode ? '开始组织' : '发送' }}
          </button>
        </div>
      </div>
    </footer>

    <ConfirmDialog
      :open="pendingClear"
      title="清空会话"
      message="确定清空当前会话的全部消息？此操作不可恢复。"
      confirm-text="清空"
      @confirm="confirmClear"
      @cancel="pendingClear = false"
    />

    <Teleport to="body">
      <div v-if="fileView" class="fv-mask" @click.self="closeFileView">
        <div class="fv" role="dialog" aria-modal="true">
          <header class="fv-head">
            <span class="fv-path" :title="fileView.path">{{ fileView.path }}</span>
            <span class="fv-acts">
              <template v-if="fvEditing">
                <button class="ghost" :disabled="fvSaving" @click="saveEdit">保存</button>
                <button class="ghost" :disabled="fvSaving" @click="cancelEdit">取消</button>
              </template>
              <template v-else>
                <button class="ghost" @click="startEdit">编辑</button>
                <button class="ghost" @click="openVersions">历史版本</button>
                <button class="ghost" @click="downloadFile(fileView.path)">下载</button>
                <button class="ghost" @click="closeFileView">关闭</button>
              </template>
            </span>
          </header>
          <div v-if="!fvEditing && fvPreviewIndex !== null" class="fv-banner">
            <span>正在预览历史版本 #{{ fvPreviewIndex }}（只读）</span>
            <button class="ghost" @click="exitPreview">返回当前内容</button>
          </div>
          <div v-else-if="!fvEditing && fvDiff" class="fv-banner">
            <span class="fv-diff-title" :title="fvDiff.label">对比：{{ fvDiff.label }}</span>
            <span class="fv-diff-stats">
              <b class="pos">+{{ fvDiff.added }}</b>
              <b class="neg">-{{ fvDiff.removed }}</b>
              <span>行</span>
            </span>
            <button class="ghost" @click="exitDiff">退出对比</button>
          </div>
          <textarea
            v-if="fvEditing"
            v-model="fvDraft"
            class="fv-editor"
            spellcheck="false"
            aria-label="编辑文件内容"
          ></textarea>
          <div v-else-if="fvDiff" class="fv-diff">
            <div v-for="(row, ri) in fvDiffRows" :key="ri" class="diff-row" :class="row.type">
              <span class="diff-ln">{{ row.oldNo ?? '' }}</span>
              <span class="diff-ln">{{ row.newNo ?? '' }}</span>
              <span class="diff-sign">{{ row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' ' }}</span>
              <span class="diff-text">{{ row.text }}</span>
            </div>
            <div v-if="!fvDiffRows.length" class="fv-ver-empty">两个版本内容完全相同</div>
          </div>
          <MarkdownView
            v-else-if="isMarkdownPath(fileView.path)"
            class="fv-md"
            :content="fvPreviewIndex !== null ? fvPreviewContent : fileView.content"
          />
          <pre v-else class="fv-body">{{ fvPreviewIndex !== null ? fvPreviewContent : fileView.content }}</pre>
          <div v-if="fvVersionsOpen" class="fv-versions">
            <header class="fv-ver-head">
              <span>历史版本（最新在前，回滚会先把当前内容存为新快照）</span>
              <button class="ghost" @click="closeVersions">收起</button>
            </header>
            <div v-if="fvLoadingVersions" class="fv-ver-empty">加载中…</div>
            <div v-else-if="!fvVersions.length" class="fv-ver-empty">暂无历史版本（文件被覆盖保存后才会产生快照）</div>
            <ul v-else class="fv-ver-list">
              <li
                v-for="v in fvVersions"
                :key="v.index"
                class="fv-ver-item"
                :class="{ active: verActive(v) }"
              >
                <span class="fv-ver-idx">#{{ v.index }}</span>
                <span class="fv-ver-size">{{ formatBytes(v.size) }}</span>
                <span class="fv-ver-preview" :title="v.preview">{{ v.preview }}</span>
                <span class="fv-ver-acts">
                  <button class="ghost" @click="previewVersion(v)">预览</button>
                  <button class="ghost" title="该版本与当前内容的行级对比" @click="compareVersionToCurrent(v)">对比</button>
                  <button v-if="hasOlder(v)" class="ghost" title="与上一快照（更早版本）的行级对比" @click="compareVersionToPrev(v)">与上一版本对比</button>
                  <button class="ghost" :disabled="fvRestoring" @click="restoreVersion(v)">回滚到此版本</button>
                </span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 代码预览：右侧抽屉式文档区 -->
    <Teleport to="body">
      <div v-if="codePreview" class="cd-mask" @click.self="codePreview = null">
        <aside class="cd" role="dialog" aria-modal="true" aria-label="代码预览">
          <header class="cd-head">
            <span class="cd-title">代码预览</span>
            <span class="cd-lang">{{ codePreview.lang || '纯文本' }}</span>
            <span class="cd-acts">
              <button class="ghost act-btn" @click="copyPreviewCode">复制</button>
              <button class="ghost act-btn" @click="downloadCode">下载</button>
              <button class="ghost act-btn" @click="codePreview = null">关闭</button>
            </span>
          </header>
          <iframe
            v-if="isHtmlPreview"
            class="cd-frame"
            :srcdoc="codePreview.code"
            sandbox=""
            title="HTML 预览"
          />
          <pre v-else class="cd-code">{{ codePreview.code }}</pre>
        </aside>
      </div>
    </Teleport>

    <!-- 工作流列表 -->
    <Teleport to="body">
      <div v-if="wfOpen" class="wf-mask" @click.self="wfOpen = false">
        <div class="wf" role="dialog" aria-modal="true" aria-label="工作流">
          <header class="wf-head">
            <h3>工作流</h3>
            <button class="ghost" type="button" @click="wfOpen = false">✕</button>
          </header>
          <div class="wf-body">
            <p v-if="!workflows.items.length" class="wf-empty">
              还没有保存的工作流。完成一次「工作」任务后，在结果下方点击「另存为工作流」即可保存。
            </p>
            <div v-for="w in workflows.items" :key="w.id" class="wf-item">
              <div class="wf-main">
                <div class="wf-name">{{ w.name }}</div>
                <div class="wf-task" :title="w.task">{{ w.task }}</div>
                <div class="wf-meta">
                  已运行 {{ w.runs }} 次{{ w.lastRunAt ? ` · 最近 ${fmtTime(w.lastRunAt)}` : '' }}
                </div>
              </div>
              <div class="wf-acts">
                <button class="primary" type="button" @click="runWorkflow(w)">运行</button>
                <button class="ghost" type="button" @click="removeWorkflow(w)">删除</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 另存为工作流 -->
    <Teleport to="body">
      <div v-if="wfSaveFor !== null" class="wf-mask" @click.self="wfSaveFor = null">
        <div class="wf wf-small" role="dialog" aria-modal="true" aria-label="另存为工作流">
          <header class="wf-head"><h3>另存为工作流</h3></header>
          <div class="wf-body">
            <label class="wf-label">名称</label>
            <input v-model="wfName" class="wf-input" placeholder="例如：周报生成" @keydown.enter="confirmSaveWorkflow" />
            <p class="wf-hint">保存后可在「工作流」中一键重跑同一任务。</p>
          </div>
          <footer class="wf-foot">
            <button type="button" @click="wfSaveFor = null">取消</button>
            <button class="primary" type="button" :disabled="!wfName.trim()" @click="confirmSaveWorkflow">保存</button>
          </footer>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.chat {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  /* 内容列默认 1000px（可由插件布局变量调整），两侧留白随窗口自适应 */
  --gutter: max(28px, calc((100% - var(--chat-content-w, 1000px)) / 2));
}
.chat-head {
  position: relative;
  display: flex; align-items: center; gap: 10px;
  padding: 13px var(--gutter);
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 82%, transparent);
  backdrop-filter: blur(12px);
}
.chat-head h2 { font-size: 17px; margin: 0; color: var(--text); }
.spacer { flex: 1; }

/* 模式切换：对话 / 工作（顶栏居中） */
.mode-tabs {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  z-index: 1;
}
.mode-tab {
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  padding: 5px 18px;
  border-radius: 7px;
  transition: background 0.15s var(--ease-out), color 0.15s var(--ease-out);
}
.mode-tab:hover { color: var(--text); }
.mode-tab.on {
  background: var(--panel);
  color: var(--text);
  font-weight: 600;
  box-shadow: var(--shadow-1);
}
/* 窗口不够宽时取消绝对居中，避免与右侧按钮重叠。
   保留 1100px 而非并入 820px：821~1000px 视口下侧栏仍在，
   绝对居中的 tabs 会与右侧按钮组重叠，故该断点单独保留 */
@media (max-width: 1100px) {
  .mode-tabs {
    position: static;
    transform: none;
  }
}

/* ---- 消息区 ---- */
.msgs { flex: 1; overflow-y: auto; padding: 24px var(--gutter) 18px; display: flex; flex-direction: column; gap: 20px; }
.msg { display: flex; }
.msg.user { justify-content: flex-end; }

/* 用户气泡：墨底实心，略窄于内容列，右对齐；助手：占满内容列，纸面无框 */
.bubble {
  max-width: 100%;
  border-radius: 14px;
  padding: 10px 16px;
}
.msg.user .bubble {
  max-width: min(86%, 860px);
  background: var(--ink);
  color: var(--on-ink);
  border-radius: 16px;
  border-bottom-right-radius: 6px;
  padding: 9px 14px;
  box-shadow: none;
}
.msg.assistant .bubble {
  width: 100%;
  max-width: 100%;
  background: transparent;
  border: none;
  box-shadow: none;
  padding: 0;
}
.text { white-space: pre-wrap; word-break: break-word; }
.o-wait { color: var(--text-2); font-size: 13px; }
.msg-ref {
  color: var(--seal-text);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.msg-ref:hover { color: var(--seal); }
.msg.flash { animation: msg-flash 1.2s var(--ease-out); }
@keyframes msg-flash {
  0%, 100% { box-shadow: none; }
  20% { box-shadow: 0 0 0 3px var(--seal-soft); border-radius: 10px; }
}
.text.md-body { white-space: normal; }
.text.md-body :deep(h1), .text.md-body :deep(h2), .text.md-body :deep(h3) { margin: 10px 0 6px; }
.text.md-body :deep(p) { margin: 6px 0; }
.text.md-body :deep(ul), .text.md-body :deep(ol) { padding-left: 20px; margin: 6px 0; }
.text.md-body :deep(code) { background: var(--panel-2); border-radius: 4px; padding: 1px 5px; font-size: 12.5px; }
.text.md-body :deep(pre) { background: var(--panel-2); border-radius: 8px; padding: 10px 12px; overflow-x: auto; }
.text.md-body :deep(pre code) { background: transparent; padding: 0; }
.text.md-body :deep(table) { border-collapse: collapse; margin: 8px 0; }
.text.md-body :deep(th), .text.md-body :deep(td) { border: 1px solid var(--border); padding: 5px 9px; font-size: 13px; }

/* ---- 代码块：头部工具条 + 限高滚动 ---- */
.text.md-body :deep(.code-block) {
  margin: 10px 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  overflow: hidden;
}
.text.md-body :deep(.code-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px 4px 12px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border);
}
.text.md-body :deep(.code-lang) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text-2);
  letter-spacing: 0.03em;
}
.text.md-body :deep(.code-acts) { display: flex; gap: 2px; flex: 0 0 auto; }
.text.md-body :deep(.code-btn) {
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 6px;
}
.text.md-body :deep(.code-btn:hover) { background: var(--border); color: var(--text); }
.text.md-body :deep(.code-block pre) {
  margin: 0;
  max-height: 320px;
  overflow: auto;
  background: transparent;
  border-radius: 0;
  padding: 10px 12px;
}
.text.md-body :deep(.code-block pre code) { background: transparent; padding: 0; }

/* ---- 代码高亮 token 配色（朱砂/青瓷，全部走主题 CSS 变量，明暗自动切换） ----
   keyword 朱红 · string/attr 青瓷绿 · number 金黄 · title 内建 青蓝 · comment 灰斜体 */
.text.md-body :deep(.hljs-keyword),
.text.md-body :deep(.hljs-selector-tag),
.text.md-body :deep(.hljs-tag),
.text.md-body :deep(.hljs-name),
.text.md-body :deep(.hljs-doctag) { color: var(--seal-text); font-weight: 600; }
.text.md-body :deep(.hljs-string),
.text.md-body :deep(.hljs-regexp),
.text.md-body :deep(.hljs-addition),
.text.md-body :deep(.hljs-meta .hljs-string) { color: var(--jade-text); }
.text.md-body :deep(.hljs-comment),
.text.md-body :deep(.hljs-quote) { color: var(--text-2); font-style: italic; }
.text.md-body :deep(.hljs-number),
.text.md-body :deep(.hljs-literal),
.text.md-body :deep(.hljs-symbol),
.text.md-body :deep(.hljs-bullet),
.text.md-body :deep(.hljs-meta) { color: var(--warn); }
.text.md-body :deep(.hljs-title),
.text.md-body :deep(.hljs-title.function_),
.text.md-body :deep(.hljs-built_in),
.text.md-body :deep(.hljs-section),
.text.md-body :deep(.hljs-type) { color: var(--info); }
.text.md-body :deep(.hljs-attr),
.text.md-body :deep(.hljs-attribute),
.text.md-body :deep(.hljs-variable),
.text.md-body :deep(.hljs-template-variable),
.text.md-body :deep(.hljs-selector-attr),
.text.md-body :deep(.hljs-selector-class),
.text.md-body :deep(.hljs-selector-id) { color: var(--jade-text); }
.text.md-body :deep(.hljs-params) { color: var(--text); }
.text.md-body :deep(.hljs-deletion) { color: var(--seal-text); background: var(--seal-soft); }
.text.md-body :deep(.hljs-emphasis) { font-style: italic; }
.text.md-body :deep(.hljs-strong) { font-weight: 700; }
.cursor { animation: blink 1s steps(2) infinite; color: var(--seal); }
@keyframes blink { 50% { opacity: 0; } }
.meta { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; align-items: center; }
/* Token 用量徽章：小一号、次要色，避免喧宾夺主 */
.badge.tokens { font-size: 11px; padding: 3px 8px; }

/* ---- 参考来源（知识库溯源引用） ---- */
.sources {
  margin-top: 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  padding: 8px 10px;
}
.sources-head { font-size: 11.5px; color: var(--text-2); margin-bottom: 6px; }
.source-item { cursor: pointer; border-radius: 8px; transition: background 0.15s var(--ease-out); }
.source-item:hover { background: var(--panel-2); }
.source-row { display: flex; align-items: center; gap: 6px; padding: 4px 2px; min-width: 0; }
.source-idx {
  flex: none;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  font-size: 10.5px;
  color: var(--text-2);
}
.source-doc {
  flex: none;
  max-width: 38%;
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.source-loc {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--seal-text);
  background: var(--seal-soft);
}
.source-score { flex: none; font-size: 11px; color: var(--jade); }
.source-snippet {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.source-arrow { flex: none; font-size: 10px; color: var(--text-2); }
.source-full {
  margin: 4px 0 6px;
  padding: 8px 10px;
  max-height: 220px;
  overflow: auto;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
  cursor: auto;
}
.sources-more { margin-top: 6px; font-size: 11.5px; padding: 2px 8px; }

/* 回复操作：引用 / 复制 / 下载 */
.actions { display: flex; align-items: center; gap: 2px; margin-top: 6px; opacity: 0.72; transition: opacity 0.15s var(--ease-out); }
.actions:hover { opacity: 1; }
.act-btn { font-size: 11.5px; padding: 2px 7px; color: var(--text-2); }
.act-ico { display: inline-block; vertical-align: -2px; margin-right: 3px; }
.dl-wrap { position: relative; }
.dl-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  z-index: 8;
  min-width: 158px;
  padding: 4px;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-2);
}
.dl-menu button {
  border: none;
  background: transparent;
  text-align: left;
  padding: 7px 10px;
  border-radius: 6px;
  font-size: 12.5px;
  color: var(--text);
}
.dl-menu button:hover { background: var(--panel-2); }

.artifact-card {
  background: var(--panel-2);
  border: 1px dashed var(--seal);
  color: var(--seal-text);
  font-size: 12.5px;
  padding: 5px 12px;
  border-radius: 9px;
  transition: background 0.15s var(--ease-out);
}
.artifact-card:hover { background: var(--seal-soft); }
.card-btn { font-size: 12.5px; padding: 3px 10px; }

/* ---- 沙箱产物列表 ---- */
.files {
  margin-top: 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  padding: 8px 10px;
}
.files-head { font-size: 11.5px; color: var(--text-2); margin-bottom: 4px; }
.file-row { display: flex; align-items: center; gap: 4px; padding: 2px 0; }
.file-path {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- 文件查看弹窗 ---- */
.fv-mask {
  position: fixed;
  inset: 0;
  z-index: 85;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
}
.fv {
  width: min(760px, calc(100vw - 48px));
  height: min(560px, calc(100vh - 80px));
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  overflow: hidden;
}
.fv-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.fv-path {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fv-acts { display: flex; gap: 6px; flex: 0 0 auto; }
.fv-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  margin: 0;
  padding: 14px 16px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text);
}
.fv-md {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 14px 18px;
}
.fv-editor {
  flex: 1;
  min-height: 0;
  resize: none;
  border: none;
  outline: none;
  background: var(--panel);
  color: var(--text);
  padding: 14px 16px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.7;
  overflow: auto;
}
.fv-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 14px;
  font-size: 12px;
  color: var(--seal-text);
  background: var(--seal-soft);
  border-bottom: 1px solid var(--border);
}
/* 版本对比视图：新旧行号 + 增删行高亮 */
.fv-diff-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fv-diff-stats {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.fv-diff-stats .pos { color: var(--jade-text); }
.fv-diff-stats .neg { color: var(--seal-text); }
.fv-diff {
  flex: 1;
  min-height: 0;
  overflow: auto;
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.7;
}
.diff-row {
  display: flex;
  align-items: baseline;
  min-height: 1.7em;
  padding: 0 12px;
  white-space: pre-wrap;
  word-break: break-word;
}
.diff-ln {
  flex: none;
  width: 30px;
  text-align: right;
  padding-right: 8px;
  font-size: 11px;
  color: var(--text-2);
  opacity: 0.55;
  user-select: none;
}
.diff-sign { flex: none; width: 14px; user-select: none; color: var(--text-2); }
.diff-text { flex: 1; min-width: 0; color: var(--text); }
.diff-row.same .diff-text { color: var(--text-2); }
.diff-row.del { background: var(--seal-soft); }
.diff-row.del .diff-sign, .diff-row.del .diff-text { color: var(--seal-text); }
.diff-row.add { background: var(--jade-soft); }
.diff-row.add .diff-sign, .diff-row.add .diff-text { color: var(--jade-text); }
.fv-versions {
  flex: 0 0 auto;
  max-height: 42%;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border);
  background: var(--panel-2);
}
.fv-ver-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  font-size: 12px;
  color: var(--text-2);
  border-bottom: 1px solid var(--border);
}
.fv-ver-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}
.fv-ver-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  font-size: 12px;
  border-bottom: 1px dashed var(--border);
}
.fv-ver-item.active { background: var(--seal-soft); }
.fv-ver-idx {
  flex: 0 0 auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--seal-text);
}
.fv-ver-size { flex: 0 0 auto; color: var(--text-2); }
.fv-ver-preview {
  flex: 1;
  min-width: 0;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fv-ver-acts { display: flex; gap: 6px; flex: 0 0 auto; }
.fv-ver-empty { padding: 14px; font-size: 12px; color: var(--text-2); }

/* ---- 工作流弹窗 ---- */
.wf-mask {
  position: fixed;
  inset: 0;
  z-index: 83;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
}
.wf {
  width: min(620px, calc(100vw - 40px));
  max-height: min(560px, calc(100vh - 80px));
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  overflow: hidden;
}
.wf-small { width: min(420px, calc(100vw - 40px)); }
.wf-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 13px 18px 10px;
  border-bottom: 1px solid var(--border);
}
.wf-head h3 { margin: 0; font-size: 15px; }
.wf-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 18px 16px; }
.wf-empty { color: var(--text-2); font-size: 12.5px; line-height: 1.7; margin: 8px 0; }
.wf-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.wf-item:first-of-type { border-top: none; }
.wf-main { flex: 1; min-width: 0; }
.wf-name { font-size: 13.5px; font-weight: 600; color: var(--text); }
.wf-task {
  font-size: 12px;
  color: var(--text-2);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wf-meta { font-size: 11px; color: var(--text-2); margin-top: 3px; }
.wf-acts { display: flex; gap: 6px; flex: 0 0 auto; }
.wf-acts button { font-size: 12px; padding: 4px 12px; }
.wf-label { display: block; font-size: 12.5px; color: var(--text-2); margin-bottom: 6px; }
.wf-input { width: 100%; }
.wf-hint { font-size: 11.5px; color: var(--text-2); margin: 8px 0 0; }
.wf-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 18px;
  border-top: 1px solid var(--border);
}

/* 计划确认开关 */
.plan-toggle { gap: 6px; }
.plan-dot {
  width: 6px; height: 6px; border-radius: 50%;
  background: var(--text-2);
}
.plan-toggle.on .plan-dot { background: var(--seal); }
.cd-mask {
  position: fixed;
  inset: 0;
  z-index: 86;
  background: rgba(16, 18, 22, 0.3);
  display: flex;
  justify-content: flex-end;
}
.cd {
  width: min(620px, 92vw);
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border-left: 1px solid var(--border);
  box-shadow: var(--shadow-2);
  animation: cd-in 0.2s var(--ease-out);
}
@keyframes cd-in {
  from { transform: translateX(16px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
.cd-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
.cd-title { font-size: 13.5px; font-weight: 600; color: var(--text); }
.cd-lang {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text-2);
  background: var(--panel-2);
  border-radius: 5px;
  padding: 1px 7px;
}
.cd-acts { margin-left: auto; display: flex; gap: 2px; flex: 0 0 auto; }
.cd-code {
  flex: 1;
  min-height: 0;
  overflow: auto;
  margin: 0;
  padding: 14px 16px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre;
  color: var(--text);
}
.cd-frame {
  flex: 1;
  min-height: 0;
  width: 100%;
  border: none;
  background: #fff;
}
.hero { margin: auto; max-width: 640px; text-align: center; padding: 30px 10px; position: relative; }
.hero-logo {
  width: 76px; height: 76px;
  object-fit: contain;
  opacity: 0.92;
  margin-bottom: 10px;
}
.hero-title {
  font-size: 40px;
  line-height: 1.2;
  margin: 0 0 10px;
  color: var(--text);
  letter-spacing: 0.1em;
}
.seal-text { color: var(--seal); }
.hero-sub { color: var(--text-2); font-size: 14.5px; margin: 0 0 26px; }

/* 首次上手引导：只在没有可用模型时出现，配置完成后自动消失 */
.setup-card {
  margin: 0 auto 22px;
  max-width: 460px;
  padding: 16px 18px 14px;
  text-align: center;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-1);
}
.setup-title { margin: 0 0 4px; font-size: 15px; color: var(--text); font-weight: 600; }
.setup-desc { margin: 0 0 12px; font-size: 12.5px; color: var(--text-2); }
.setup-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
.setup-note { margin: 10px 0 0; font-size: 11.5px; color: var(--text-2); line-height: 1.6; }
.setup-ok { margin: -10px 0 20px; font-size: 12.5px; color: var(--jade-text); }

.templates {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  max-width: 520px;
  margin: 0 auto;
  text-align: left;
}
.template {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  color: var(--text-2);
  box-shadow: var(--shadow-1);
  transition: color 0.15s var(--ease-out), border-color 0.15s var(--ease-out), transform 0.15s var(--ease-out);
}
.template:hover {
  color: var(--text);
  border-color: var(--seal);
  transform: translateY(-1px);
  box-shadow: var(--shadow-2);
}
.tpl-title { font-size: 13px; font-weight: 600; color: var(--text); }
.tpl-desc { font-size: 11.5px; color: var(--text-2); line-height: 1.5; }

/* ---- 输入区 ---- */
.composer { padding: 8px var(--gutter) 18px; }
.composer-box {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 12px 14px 10px;
  box-shadow: var(--shadow-1);
  transition: border-color 0.2s var(--ease-out), box-shadow 0.2s var(--ease-out);
}
.composer-box:focus-within {
  border-color: var(--seal);
  box-shadow: 0 0 0 3px var(--seal-soft);
}
.composer textarea {
  width: 100%;
  resize: none;
  border: none;
  background: transparent;
  padding: 0;
  box-shadow: none !important;
}
.quote-bar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.quote-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  font-size: 12px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--seal-soft);
  border: 1px solid transparent;
  color: var(--seal-text);
}
.quote-chip:hover { border-color: var(--seal); }
.quote-token { font-weight: 600; }
.quote-title {
  opacity: 0.85;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}
.quote-x { opacity: 0.6; padding: 0 2px; }
.quote-x:hover { opacity: 1; }
.composer-bar { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; }
.hint { flex: 1; color: var(--text-2); font-size: 12px; }

/* ---- composer 工具栏 ---- */
.tools { display: flex; align-items: center; gap: 4px; min-width: 0; }
.tool {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: transparent;
  color: var(--text-2);
  padding: 6px 8px;
  border-radius: 8px;
  font-size: 12px;
  max-width: 220px;
}
.tool-ico { display: grid; place-items: center; }
.tool-ico :deep(svg) { width: 16px; height: 16px; display: block; }
.tool-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tool:hover { color: var(--text); background: var(--panel-2); }
.tool.on {
  color: var(--seal-text);
  background: var(--seal-soft);
  animation: mic-pulse 1.6s ease-in-out infinite;
}
/* 项目目录已设置：常亮但不闪烁（闪烁只给语音识别用） */
.tool.set { color: var(--seal-text); background: var(--seal-soft); }
.workdir-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  margin-bottom: 8px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-2);
}
.workdir-ico { display: grid; place-items: center; flex: 0 0 auto; }
.workdir-ico :deep(svg) { width: 13px; height: 13px; display: block; }
.workdir-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.workdir-x { border: none; background: transparent; color: var(--text-2); font-size: 10px; padding: 0 2px; opacity: 0.7; }
.workdir-x:hover { opacity: 1; color: var(--seal); }
@keyframes mic-pulse {
  0%, 100% { box-shadow: 0 0 0 0 var(--seal-soft); }
  50% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--seal) 18%, transparent); }
}
.model-btn { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.caret { font-size: 10px; opacity: 0.7; }
.model-wrap { position: relative; }
.model-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 8px);
  z-index: 12;
  min-width: 230px;
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-2);
}
.model-menu button {
  border: none;
  background: transparent;
  text-align: left;
  padding: 7px 10px;
  border-radius: 6px;
  font-size: 12.5px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-menu button:hover { background: var(--panel-2); }
.model-menu button.on { background: var(--seal-soft); color: var(--seal-text); font-weight: 600; }
.menu-cap {
  padding: 7px 10px 3px;
  font-size: 11px;
  color: var(--text-2);
  letter-spacing: 0.05em;
}

/* ---- 附件预览 ---- */
.attach-bar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; align-items: flex-start; }
.img-chip {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--border);
  flex: 0 0 auto;
}
.img-chip img { width: 100%; height: 100%; object-fit: cover; display: block; }
.doc-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 200px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-2);
  flex: 0 0 auto;
}
.doc-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.doc-note {
  flex: 0 0 auto;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10px;
  color: var(--seal-text);
  background: var(--seal-soft);
}
.doc-chip.reading { color: var(--text-2); font-style: italic; }
.chip-x {
  position: absolute;
  top: 1px;
  right: 1px;
  width: 16px;
  height: 16px;
  padding: 0;
  display: grid;
  place-items: center;
  font-size: 9px;
  border-radius: 50%;
  background: var(--ink);
  color: var(--on-ink);
  border: none;
  opacity: 0.85;
}
.doc-chip .chip-x { position: static; width: 12px; height: 12px; font-size: 8px; background: transparent; color: var(--text-2); }
.chip-x:hover { opacity: 1; background: var(--seal); color: #fff; }

/* ---- 消息里的图片 ---- */
.msg-images { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; justify-content: flex-end; }
.msg-images img {
  max-width: 180px;
  max-height: 140px;
  border-radius: 10px;
  cursor: zoom-in;
  object-fit: cover;
  border: 1px solid color-mix(in srgb, var(--on-ink) 14%, transparent);
}
.stop-btn {
  color: var(--seal-text);
  border-color: var(--seal);
  background: var(--seal-soft);
  font-weight: 600;
}
.stop-btn:hover { border-color: var(--seal-strong); color: var(--seal); }

/* 工作模式：暂停/继续/停止统一为图标按钮，贴右侧与发送按钮同排 */
.run-actions { display: flex; align-items: center; gap: 6px; margin-left: auto; margin-right: 8px; }
.icon-act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-2);
}
.icon-act:hover { color: var(--text); border-color: var(--border-strong); background: var(--panel-2); }
.icon-act.stop { color: var(--seal-text); border-color: var(--seal); background: var(--seal-soft); }
.icon-act.stop:hover { color: var(--seal); border-color: var(--seal-strong); }
.icon-act .tool-ico { display: inline-flex; width: 18px; height: 18px; }
.icon-act .tool-ico svg { width: 18px; height: 18px; }

/* ============================================================
   窄屏 / 移动端（≤820px，与 App.vue 抽屉断点一致）
   桌面（≥820px）不受影响；mode-tabs 静态化仍沿用 ≤1100px 断点
   ============================================================ */
@media (max-width: 820px) {
  .chat { --gutter: 16px; }
  .templates { grid-template-columns: 1fr; max-width: 340px; }

  /* 顶栏：压缩水平间距，但保持 ≥40px 可点高度 */
  .chat-head { gap: 6px; }
  .chat-head > button { min-height: 40px; padding: 6px 8px; }
  .mode-tabs { padding: 2px; }
  .mode-tab { padding: 8px 14px; }

  .msgs { padding: 16px var(--gutter) 14px; gap: 16px; }
  .msg.user .bubble { max-width: 92%; }
  .hero { padding: 20px 4px; }
  .hero-logo { width: 60px; height: 60px; }
  .hero-title { font-size: 30px; }

  /* 消息操作 / 来源 / 文件行：适度加大可点区域 */
  .act-btn { padding: 6px 10px; min-height: 34px; }
  .card-btn { padding: 5px 10px; }
  .source-row { padding: 8px 2px; }
  .source-doc { max-width: 44%; }
  .file-row { padding: 4px 0; gap: 6px; }

  /* 输入区：工具按钮触控化，附件 / 语音 / 模型 / 确认计划全部保留 */
  .composer { padding: 8px var(--gutter) max(14px, env(safe-area-inset-bottom)); }
  .composer textarea { font-size: 16px; }
  .composer-bar { gap: 8px; }
  .tools { gap: 0; }
  .tool { min-height: 40px; padding: 6px; }
  .composer-bar .primary, .composer-bar .stop-btn { min-height: 40px; padding: 6px 16px; }
  .composer-bar .icon-act { width: 38px; height: 38px; }
  .model-menu { min-width: 210px; max-height: 46vh; -webkit-overflow-scrolling: touch; }
  .dl-menu button { padding: 10px 12px; }

  /* 触屏滚动优化：代码块 / 来源原文 / 文件内容 / diff / 代码预览 */
  .text.md-body :deep(pre),
  .source-full,
  .fv-body,
  .fv-editor,
  .fv-diff,
  .cd-code { -webkit-overflow-scrolling: touch; }
  /* 窄屏表格横向滚动 */
  .text.md-body :deep(table) { display: block; overflow-x: auto; -webkit-overflow-scrolling: touch; }

  /* 弹窗统一窄屏宽度：min(92vw, 原宽) */
  .fv { width: min(92vw, 760px); height: min(560px, calc(100vh - 48px)); }
  .fv-head { padding: 10px 12px; gap: 6px; }
  .wf { width: min(92vw, 620px); max-height: min(560px, calc(100vh - 48px)); }
  .wf-small { width: min(92vw, 420px); }
  .wf-body { padding: 12px 14px 16px; }
  .wf-item { flex-wrap: wrap; }
  .wf-acts button { min-height: 38px; padding: 6px 14px; }

  /* 代码预览右侧抽屉：窄屏改为全屏覆盖 */
  .cd { width: 100vw; max-width: 100vw; border-left: none; }
}
</style>
