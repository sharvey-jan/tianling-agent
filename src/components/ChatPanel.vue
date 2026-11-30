<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useChatStore } from '../stores/chat'
import { useSettingsStore } from '../stores/settings'
import { useToastStore } from '../stores/toast'
import { useArtifactStore } from '../stores/artifacts'
import { api } from '../api/tianling'
import { renderMarkdown } from '../utils/md'
import { providerName } from '../utils/providers'
import { copyText, downloadMarkdown, downloadWord, printPdf } from '../utils/export'
import AgentActivity from './AgentActivity.vue'
import ThemeToggle from './ThemeToggle.vue'
import ConfirmDialog from './ConfirmDialog.vue'

const chat = useChatStore()
const settings = useSettingsStore()
const toast = useToastStore()
const artifacts = useArtifactStore()
const input = ref('')
const scroller = ref<HTMLElement>()
const composerEl = ref<HTMLTextAreaElement>()
const downloadFor = ref<number | null>(null)
const pendingClear = ref(false)

function confirmClear() {
  pendingClear.value = false
  chat.clearActive()
}

/* ---- 附件：图片与文本文档 ---- */
const svg = (paths: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
const ICON_PAPERCLIP =
  '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>'
const ICON_MIC =
  '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>'

interface DocAttach { name: string; content: string }
const images = ref<string[]>([])
const docs = ref<DocAttach[]>([])
const fileInput = ref<HTMLInputElement>()
const MAX_IMAGES = 4
const MAX_IMG_BYTES = 4 * 1024 * 1024
const MAX_DOC_BYTES = 120 * 1024
const TEXT_EXTS = ['txt', 'md', 'markdown', 'csv', 'json', 'log', 'xml', 'html', 'htm', 'yaml', 'yml', 'ini', 'conf', 'js', 'ts', 'jsx', 'tsx', 'py', 'go', 'java', 'c', 'cpp', 'h', 'rs', 'sql', 'sh']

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

/** 大图等比压缩到最长边 1280px，转 JPEG 降低体积（GIF 会失去动画） */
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

/** 粗略判断模型是否支持视觉输入 */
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
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result === 'string') docs.value.push({ name: f.name, content: reader.result })
      }
      reader.readAsText(f)
    } else {
      toast.error(`暂不支持发送「${f.name}」，仅支持图片与文本类文件`)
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
/** 是否跟随到底部：仅当用户本来就停留在底部时才自动滚动 */
const stick = ref(true)

function onScroll() {
  const el = scroller.value
  if (!el) return
  stick.value = el.scrollHeight - el.scrollTop - el.clientHeight < 60
}
function scrollToBottom() {
  nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function send() {
  const raw = input.value.trim()
  if (!raw || chat.sending || !settings.ready) return
  if (chat.deepMode && images.value.length) {
    toast.error('智能组织暂不支持图片，请切换到智能对话后发送')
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
  stick.value = true
  chat.send(raw, expanded, refs.length ? refs : undefined, imgs.length ? imgs : undefined)
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
}
watch(() => chat.messages.map((m) => m.content + (m.orch?.steps.map((s) => s.output).join('') ?? '')).join(''), () => {
  const el = scroller.value
  if (!el || !stick.value) return
  // 用户可能刚拖动滚动条而 scroll 事件尚未派发，以当前实际位置为准
  const gap = el.scrollHeight - el.scrollTop - el.clientHeight
  if (gap > 60) {
    stick.value = false
    return
  }
  scrollToBottom()
})
watch(() => chat.activeId, () => {
  stick.value = true
  scrollToBottom()
})

/** 普通对话模式下，助手回复以 Markdown 渲染，流式时尾随光标 */
function assistantHtml(m: { content: string; streaming?: boolean }): string {
  return renderMarkdown(m.content) + (m.streaming ? '<span class="cursor">▍</span>' : '')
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

/** 发送时把 #qN 标记展开为引用上下文。 */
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

function downloadMsg(i: number, kind: 'md' | 'word' | 'pdf') {
  const m = chat.messages[i]
  if (!m?.content) return
  downloadFor.value = null
  const title = messageTitle(m.content)
  const html = renderMarkdown(m.content)
  if (kind === 'md') {
    downloadMarkdown(title, m.content)
    toast.success('已下载 Markdown')
  } else if (kind === 'word') {
    downloadWord(title, html)
    toast.success('已下载 Word')
  } else if (!printPdf(title, html)) {
    toast.error('无法打开打印窗口，请检查浏览器弹窗权限')
  }
}

function closeDownloadMenu() {
  downloadFor.value = null
  modelMenu.value = false
}
onMounted(() => {
  document.addEventListener('click', closeDownloadMenu)
  setupVoice()
})
onBeforeUnmount(() => {
  document.removeEventListener('click', closeDownloadMenu)
  recognition?.stop()
})
// 生成结束后元信息行（来源/工作记录按钮）才渲染，补一次贴底
watch(
  () => chat.sending,
  (sending) => {
    if (!sending && stick.value) scrollToBottom()
  },
)

const examples = [
  '帮我总结本地知识库里的文档要点',
  '用三点提炼这份材料的核心结论',
  '写一封会议邀请邮件',
]
const examplesDeep = [
  '为新产品发布写一份完整的市场推广方案',
  '分析知识库文档并输出一份调研报告',
  '制定下季度的团队 OKR 并说明理由',
]
function useExample(q: string) {
  input.value = q
}
function providerLabel(p?: string) {
  if (p === 'ollama') return '本地 Ollama'
  if (p === 'deepseek') return `${providerName(settings.config?.cloudProvider)} · 云端`
  return p || '未知'
}
function openArtifact(title?: string, content?: string) {
  if (!content) return
  artifacts.add(title || '未命名文档', content)
}
function savePlain(i: number) {
  const m = chat.messages[i]
  if (m?.content) artifacts.add(m.content.slice(0, 20), m.content)
  toast.success('已保存到工作记录')
}
</script>

<template>
  <section class="chat">
    <header class="chat-head">
      <h2 class="display">{{ chat.deepMode ? '智能组织' : '智能对话' }}</h2>
      <button :class="['mode-toggle', { on: chat.deepMode }]" @click="chat.deepMode = !chat.deepMode">
        <span class="mode-dot" />
        {{ chat.deepMode ? '回到智能对话' : '智能组织' }}
      </button>
      <span class="spacer" />
      <button class="ghost" @click="artifacts.visible ? artifacts.close() : (artifacts.openId = artifacts.items[0]?.id ?? '', artifacts.visible = true)">
        工作记录
      </button>
      <button v-if="chat.messages.length" class="ghost" @click="pendingClear = true">清空会话</button>
      <ThemeToggle />
    </header>

    <div ref="scroller" class="msgs" @scroll="onScroll">
      <div v-if="!chat.messages.length" class="hero rise-in">
        <img class="hero-logo" src="/color-logo.png" alt="" aria-hidden="true" />
        <h1 class="hero-title display">
          <template v-if="!chat.deepMode">你好，我是<span class="seal-text">牛马智驾</span></template>
          <template v-else>智能组织<span class="seal-text">已就绪</span></template>
        </h1>
        <p class="hero-sub">
          <template v-if="chat.deepMode">Planner 规划 → Worker 执行 → Critic 评审修订，产出可直接使用的文档。</template>
        </p>
        <div class="examples">
          <button v-for="(q, i) in (chat.deepMode ? examplesDeep : examples)" :key="q"
                  class="example-chip rise-in" :style="{ animationDelay: 60 + i * 60 + 'ms' }"
                  @click="useExample(q)">
            {{ q }}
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
          <AgentActivity v-if="m.orch && m.orch.activities?.length" :orch="m.orch" />
          <div v-if="m.orch && m.orch.steps.length" class="text md-body" v-html="renderMarkdown(m.content)" />
          <div v-else-if="m.orch && m.streaming" class="text o-wait">
            多智能体正在规划任务<span class="cursor">▍</span>
          </div>
          <div v-else-if="m.role === 'assistant'" class="text md-body" v-html="assistantHtml(m)" />
          <div v-else class="text">
            <template v-for="(part, pi) in messageParts(m)" :key="pi">
              <a v-if="part.token" class="msg-ref" @click="locateQuote(part.index ?? 0)">{{ part.token }}</a>
              <template v-else>{{ part.text }}</template>
            </template>
          </div>
          <div v-if="m.role === 'assistant' && !m.streaming && m.route" class="meta">
            <span class="badge brand">{{ providerLabel(m.route.provider) }}</span>
            <span class="badge" :title="m.route.reason">{{ m.route.reason }}</span>
            <span v-if="m.hits" class="badge jade">引用 {{ m.hits }} 条知识库片段</span>
          </div>
          <div v-if="m.orch?.artifact?.content && !m.streaming" class="meta">
            <button class="artifact-card" @click="openArtifact(m.orch?.artifact?.title, m.orch?.artifact?.content)">
              {{ m.orch?.artifact?.title || '最终成果' }} · 打开工作记录
            </button>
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
                <button @click="downloadMsg(i, 'word')">Word (.doc)</button>
                <button @click="downloadMsg(i, 'pdf')">PDF（打印）</button>
              </div>
            </span>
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
        <div v-if="images.length || docs.length" class="attach-bar">
          <span v-for="(img, i) in images" :key="`img-${i}`" class="img-chip">
            <img :src="img" alt="待发送图片" />
            <button type="button" class="chip-x" title="移除" @click="removeImage(i)">✕</button>
          </span>
          <span v-for="(d, i) in docs" :key="`doc-${i}`" class="doc-chip" :title="d.name">
            <span class="doc-name">{{ d.name }}</span>
            <button type="button" class="chip-x" title="移除" @click="removeDoc(i)">✕</button>
          </span>
        </div>
        <textarea
          ref="composerEl"
          v-model="input"
          rows="3"
          :placeholder="chat.deepMode ? '描述一个完整任务，多智能体将规划并协作完成…' : '输入指令，Enter 发送，Shift+Enter 换行…'"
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
                   accept="image/*,.txt,.md,.markdown,.csv,.json,.log,.xml,.html,.htm,.yaml,.yml,.ini,.conf,.js,.ts,.jsx,.tsx,.py,.go,.java,.c,.cpp,.h,.rs,.sql,.sh"
                   @change="onFiles" />
          </div>
          <button v-if="chat.sending" class="stop-btn" @click="chat.stop()">
            {{ chat.deepMode ? '停止组织' : '停止生成' }}
          </button>
          <button v-else class="primary" :disabled="chat.sending || !input.trim() || !settings.ready" @click="send">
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
  </section>
</template>

<style scoped>
.chat { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.chat-head {
  display: flex; align-items: center; gap: 10px;
  padding: 13px clamp(24px, 7vw, 96px);
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 82%, transparent);
  backdrop-filter: blur(12px);
}
.chat-head h2 { font-size: 17px; margin: 0; color: var(--text); }
.spacer { flex: 1; }

.mode-toggle {
  display: inline-flex; align-items: center; gap: 7px;
  font-size: 12.5px;
  padding: 5px 13px;
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-strong);
}
.mode-dot {
  width: 6px; height: 6px; border-radius: 50%;
  background: var(--text-2);
  transition: background 0.2s var(--ease-out), box-shadow 0.2s var(--ease-out);
}
.mode-toggle.on {
  background: var(--seal-soft);
  color: var(--seal-text);
  border-color: var(--seal);
  font-weight: 600;
}
.mode-toggle.on .mode-dot {
  background: var(--seal);
  box-shadow: 0 0 0 3px var(--seal-soft);
}

/* ---- 消息区 ---- */
.msgs { flex: 1; overflow-y: auto; padding: 24px clamp(24px, 7vw, 96px) 18px; display: flex; flex-direction: column; gap: 20px; }
.msg { display: flex; }
.msg.user { justify-content: flex-end; }

/* 用户气泡：墨底实心；助手：纸面无框，靠留白与层级区分 */
.bubble {
  max-width: min(78%, 720px);
  border-radius: 14px;
  padding: 10px 16px;
}
.msg.user .bubble {
  background: var(--ink);
  color: var(--on-ink);
  border-radius: 16px;
  border-bottom-right-radius: 6px;
  padding: 9px 14px;
  box-shadow: none;
}
.msg.assistant .bubble {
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
.cursor { animation: blink 1s steps(2) infinite; color: var(--seal); }
@keyframes blink { 50% { opacity: 0; } }
.meta { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; align-items: center; }

/* 回复操作：引用 / 复制 / 下载 */
.actions { display: flex; align-items: center; gap: 2px; margin-top: 6px; opacity: 0.72; transition: opacity 0.15s var(--ease-out); }
.actions:hover { opacity: 1; }
.act-btn { font-size: 11.5px; padding: 2px 7px; color: var(--text-2); }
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

/* ---- 英雄空状态 ---- */
.hero { margin: auto; max-width: 560px; text-align: center; padding: 30px 10px; position: relative; }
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
.examples { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; }
.example-chip {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-2);
  font-size: 13px;
  padding: 8px 18px;
  box-shadow: var(--shadow-1);
}
.example-chip:hover {
  color: var(--seal-text);
  border-color: var(--seal);
  transform: translateY(-1px);
  box-shadow: var(--shadow-2);
}

/* ---- 输入区 ---- */
.composer { padding: 8px clamp(24px, 7vw, 96px) 18px; }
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
.tool:hover { color: var(--text); background: var(--panel-2); }
.tool.on {
  color: var(--seal-text);
  background: var(--seal-soft);
  animation: mic-pulse 1.6s ease-in-out infinite;
}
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
</style>
