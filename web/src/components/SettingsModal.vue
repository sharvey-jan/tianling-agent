<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useSettingsStore } from '../stores/settings'
import { useToastStore } from '../stores/toast'
import { useMemoryStore } from '../stores/memory'
import { useHostStore } from '../stores/host'
import { useUpdateStore } from '../stores/update'
import { mergeDesktopMcp } from '../utils/hostMcp'
import type { LLMConfig } from '../api/tianling'
import { PROVIDER_PRESETS, type ProviderPreset } from '../utils/providers'
import { probeOllama } from '../utils/ollama'
import { applyTeamPack, buildTeamPack, decryptTeamPack, encryptTeamPack, packStats, type TeamPack } from '../utils/teamPack'
import { downloadPack, isDesktopHost, remoteInfo, testWebdav, uploadPack, type WebDavConfig } from '../utils/webdav'
import { decryptSecret, encryptSecret } from '../utils/secret'
import { downloadBlob } from '../utils/export'
import { formatBytes } from '../utils/format'
import { SKINS } from '../config/skins'
import { setSkin, setThemeMode, skin, themeMode } from '../utils/theme'
import ConfirmDialog from './ConfirmDialog.vue'
import {
  backupIO,
  collectBackup,
  downloadBackup,
  restoreBackup,
  summarizeBackup,
  type BackupBundle,
  type BackupSummary,
} from '../utils/backup'

const settings = useSettingsStore()
const toast = useToastStore()
const memory = useMemoryStore()
const host = useHostStore()
const updates = useUpdateStore()

const DEFAULTS: LLMConfig = {
  localBaseUrl: '/api/ollama',
  localModel: 'qwen2.5:7b',
  cloudProvider: 'deepseek',
  cloudBaseUrl: '/api/deepseek',
  cloudModel: 'deepseek-chat',
  cloudApiKey: '',
  embedModel: 'nomic-embed-text',
  routeMode: 'auto',
  searchProvider: 'deepseek',
  searchBaseUrl: '/api/search',
  searchApiKey: '',
  mcpServers: '',
  temperature: 0.7,
}

const form = reactive<LLMConfig>(JSON.parse(JSON.stringify(settings.config ?? DEFAULTS)))

const tabs = [
  { id: 'route', label: '路由与通道' },
  { id: 'appearance', label: '视觉外观' },
  { id: 'local', label: '本地推理' },
  { id: 'cloud', label: '在线推理' },
  { id: 'generate', label: '生成参数' },
  { id: 'search', label: '网络搜索' },
  { id: 'memory', label: '长期记忆' },
  ...(window.__TIANLING_DESKTOP__ ? [{ id: 'host', label: '本机能力' }] : []),
  ...(window.__TIANLING_DESKTOP__ ? [{ id: 'about', label: '关于与更新' }] : []),
  { id: 'backup', label: '数据与备份' },
  { id: 'privacy', label: '隐私与数据' },
]
const active = ref(settings.settingsTab || 'route')
const showKey = ref(false)

const modeOptions = [
  { id: 'system' as const, label: '跟随系统' },
  { id: 'light' as const, label: '浅色' },
  { id: 'dark' as const, label: '深色' },
]

/* ---- 模型列表 ---- */
const models = ref<string[]>([])
const modelsLoading = ref(false)

async function loadModels(silent = false) {
  const base = form.cloudBaseUrl.trim().replace(/\/$/, '')
  const key = form.cloudApiKey.trim()
  if (!base || !key) {
    if (!silent) toast.error('请先填写服务地址与 API Key')
    return
  }
  modelsLoading.value = true
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 8000)
  try {
    const headers: Record<string, string> =
      form.cloudProvider === 'claude'
        ? {
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          }
        : { Authorization: `Bearer ${key}` }
    const res = await fetch(`${base}/v1/models`, { headers, signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : []
    const ids = list
      .map((m: Record<string, unknown> | string) => (typeof m === 'string' ? m : m?.id || m?.name))
      .filter((x: unknown): x is string => typeof x === 'string' && !!x)
    models.value = Array.from(new Set(ids))
    if (!models.value.length) throw new Error('接口未返回模型列表')
    if (!silent) toast.success(`已加载 ${models.value.length} 个模型`)
  } catch (e) {
    models.value = []
    if (!silent) {
      const msg = e instanceof DOMException && e.name === 'AbortError' ? '请求超时' : (e as Error).message || String(e)
      toast.error('模型列表加载失败：' + msg)
    }
  } finally {
    window.clearTimeout(timer)
    modelsLoading.value = false
  }
}

function selectTab(id: string) {
  active.value = id
  if (id === 'cloud' && !models.value.length) void loadModels(true)
  if (id === 'local' && ollamaState.value === 'unknown') void checkOllama(true)
  if (id === 'backup' && dav.baseUrl.trim()) void refreshRemote(true)
}

const localReady = computed(() => !!form.localModel.trim() && !!form.localBaseUrl.trim())
const cloudReady = computed(() => !!form.cloudApiKey.trim() && !!form.cloudModel.trim())

/* ---- 本机 Ollama 检测：不消耗 token，只访问本地接口，帮用户判断是否真的可用 ---- */
const ollamaState = ref<'unknown' | 'checking' | 'ok' | 'fail'>('unknown')
const ollamaModels = ref<string[]>([])
async function checkOllama(silent = false) {
  const base = form.localBaseUrl.trim()
  if (!base) {
    if (!silent) toast.error('请先填写本地服务地址')
    return
  }
  ollamaState.value = 'checking'
  try {
    const names = await probeOllama(base, silent ? 2000 : 5000)
    ollamaModels.value = names
    ollamaState.value = 'ok'
    if (silent) return
    if (names.length) toast.success(`已连接本机 Ollama，找到 ${names.length} 个模型`)
    else toast.info('已连接 Ollama，但还没有对话模型。先在终端执行 ollama pull qwen2.5:7b。')
  } catch {
    ollamaModels.value = []
    ollamaState.value = 'fail'
    if (!silent) toast.error('没检测到本机 Ollama。确认已安装并启动后重试；也可以先改用在线模型。')
  }
}
const ollamaLabel = computed(() => {
  if (ollamaState.value === 'ok') return ollamaModels.value.length ? `已连接 · ${ollamaModels.value.length} 个模型` : '已连接 · 无模型'
  if (ollamaState.value === 'checking') return '检测中…'
  if (ollamaState.value === 'fail') return '未检测到'
  return '未检测'
})

const routeOptions = computed(() => [
  {
    value: 'auto' as const,
    label: '智能路由',
    desc: '按任务复杂度与隐私内容自动选择本地或云端',
    ok: localReady.value || cloudReady.value,
  },
  {
    value: 'local' as const,
    label: '仅本地',
    desc: '所有推理留在本机，需要 Ollama 已安装模型',
    ok: localReady.value,
  },
  {
    value: 'cloud' as const,
    label: '仅云端',
    desc: '直接使用 DeepSeek，响应更稳定',
    ok: cloudReady.value,
  },
])

const presets = [
  { label: '精确', value: 0.2 },
  { label: '平衡', value: 0.7 },
  { label: '创意', value: 1.1 },
]
const isPreset = (v: number) => Math.abs(form.temperature - v) < 0.001

/** 切换厂家时暂存当前通道配置，切回来可以恢复。 */
const providerCache: Record<string, { baseUrl: string; model: string; apiKey: string }> = {}

function pickProvider(p: ProviderPreset) {
  if (form.cloudProvider === p.id) return
  providerCache[form.cloudProvider] = {
    baseUrl: form.cloudBaseUrl,
    model: form.cloudModel,
    apiKey: form.cloudApiKey,
  }
  form.cloudProvider = p.id
  models.value = []
  const cached = providerCache[p.id]
  if (cached) {
    form.cloudBaseUrl = cached.baseUrl
    form.cloudModel = cached.model
    form.cloudApiKey = cached.apiKey
  } else {
    form.cloudBaseUrl = p.baseUrl
    form.cloudModel = p.model
    form.cloudApiKey = ''
  }
  if (form.cloudApiKey.trim()) void loadModels(true)
}

function close() {
  settings.settingsOpen = false
}

function reset() {
  const keepMcp = settings.config?.mcpServers ?? form.mcpServers
  Object.assign(form, DEFAULTS)
  form.mcpServers = keepMcp
  for (const k of Object.keys(providerCache)) delete providerCache[k]
}

function validate(): string {
  if (!form.localBaseUrl.trim()) return '本地服务地址不能为空'
  if (!form.cloudBaseUrl.trim()) return '在线推理服务地址不能为空'
  if (!form.cloudModel.trim()) return '在线推理模型不能为空'
  if (form.searchProvider === 'bing' && !form.searchBaseUrl.trim()) return 'Bing 搜索代理地址不能为空'
  return ''
}

async function save() {
  const err = validate()
  if (err) {
    toast.error(err)
    return
  }
  // MCP 配置已在主页面 MCP 面板维护，这里保留当前值不被覆盖
  form.mcpServers = settings.config?.mcpServers ?? form.mcpServers
  await settings.save({ ...form })
  close()
  toast.success('配置已保存')
}

/* ---- 本机能力（仅桌面端） ---- */
const hostMode = ref<HostMode>(host.mode)
const hostBusy = ref(false)
const hostOptions: { id: HostMode; label: string; desc: string }[] = [
  { id: 'off', label: '关闭', desc: '智能体不能访问本机命令与真实文件。' },
  { id: 'ask', label: '需审批', desc: '文件读写、查找与命令执行前都会弹窗确认。' },
  { id: 'full', label: '完全控制', desc: '任意磁盘文件可读写查找，命令与桌面 / 模拟器操作均直接执行（免逐次确认）。' },
]
watch(
  () => settings.settingsOpen,
  (open) => {
    if (open) {
      const tab = settings.settingsTab || 'route'
      active.value = tab
      if (tab === 'cloud' && !models.value.length) void loadModels(true)
      if (tab === 'local' && ollamaState.value === 'unknown') void checkOllama(true)
      hostMode.value = host.mode
      void updates.load()
    }
  },
)
watch(
  () => host.mode,
  (m) => {
    hostMode.value = m
  },
)

async function syncDesktopMcp(enabled: boolean) {
  const cfg = settings.config
  if (!cfg) return
  const merged = mergeDesktopMcp(cfg.mcpServers, enabled, host.isWindows)
  if (merged === cfg.mcpServers) return
  await settings.save({ ...cfg, mcpServers: merged })
  form.mcpServers = merged
}

async function pickHostMode(next: HostMode) {
  if (hostBusy.value || !host.supported || next === hostMode.value) return
  hostBusy.value = true
  try {
    const applied = await host.setMode(next)
    hostMode.value = applied
    if (applied !== next) {
      toast.info('已取消切换本机能力模式')
      return
    }
    await syncDesktopMcp(applied !== 'off')
    toast.success(
      applied === 'off' ? '本机能力已关闭' : applied === 'ask' ? '已启用本机能力（需审批）' : '已启用完全控制',
    )
  } catch (e) {
    toast.error((e as Error).message || String(e))
  } finally {
    hostBusy.value = false
  }
}

/* ---- 关于与更新（仅桌面端） ---- */
async function checkUpdate() {
  await updates.check()
  if (updates.status === 'none') toast.success('已是最新版本')
  else if (updates.status === 'error') toast.error(updates.statusText)
}

async function installUpdate() {
  const ok = await updates.install()
  if (!ok) toast.error('更新尚未下载完成')
}

/* ---- 长期记忆 ---- */
const newMemory = ref('')
const pendingClear = ref(false)

function addManual() {
  const text = newMemory.value.trim()
  if (!text) return
  if (memory.add(text, 'manual')) {
    newMemory.value = ''
    toast.success('已添加记忆')
  } else {
    toast.error('该记忆已存在')
  }
}

function confirmClear() {
  memory.clear()
  pendingClear.value = false
  toast.success('已清空全部记忆')
}

/* ---- 数据与备份 ---- */
const fileInput = ref<HTMLInputElement>()
const exporting = ref(false)
const restoring = ref(false)
const pendingExport = ref(false)
const exportWithKey = ref(true)
const pendingImport = ref(false)
const importBundle = ref<BackupBundle | null>(null)
const importSummary = ref<BackupSummary | null>(null)

const hasApiKey = computed(() => !!(settings.config?.cloudApiKey || settings.config?.searchApiKey))

const exportMsg = computed(() => {
  if (exportWithKey.value) {
    return hasApiKey.value
      ? '备份将包含 API Key（已配置），请妥善保管备份文件，不要分享给他人。'
      : '将导出全部本地数据（当前未配置 API Key）。'
  }
  return '将导出全部本地数据，API Key 不会写入备份文件。'
})

function askExport(withKey: boolean) {
  exportWithKey.value = withKey
  pendingExport.value = true
}

async function doExport() {
  exporting.value = true
  try {
    const bundle = await collectBackup(backupIO, { config: settings.config, includeSecrets: exportWithKey.value })
    downloadBackup(bundle)
    toast.success('备份文件已导出')
    pendingExport.value = false
  } catch (e) {
    toast.error('导出失败：' + ((e as Error)?.message || String(e)))
  } finally {
    exporting.value = false
  }
}

const importMsg = computed(() => {
  const s = importSummary.value
  if (!s) return ''
  const cfgPart = s.hasConfig ? (s.hasApiKey ? '（含 API Key）' : '（不含 API Key）') : ''
  return (
    `导出时间：${fmtTime(s.exportedAt) || '未知'}；包含会话 ${s.sessions}、记忆 ${s.memories} 条、` +
    `工作记录 ${s.artifacts} 篇、工作流 ${s.workflows} 个、技能包 ${s.skillPacks} 个、知识库文档 ${s.kbDocs} 篇` +
    `及推理配置${cfgPart}。导入将覆盖当前全部数据。`
  )
})

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 允许重复选择同一文件
  if (!file) return
  let parsed: unknown
  try {
    parsed = JSON.parse(await file.text())
    importSummary.value = summarizeBackup(parsed)
  } catch (err) {
    toast.error('读取备份失败：' + ((err as Error)?.message || String(err)))
    return
  }
  importBundle.value = parsed as BackupBundle
  pendingImport.value = true
}

async function doRestore() {
  if (!importBundle.value) return
  restoring.value = true
  try {
    const res = await restoreBackup(importBundle.value)
    if (res.failed) {
      toast.error(`已恢复 ${res.restored} 项，${res.failed} 项失败：${res.errors.join('；')}`)
    } else {
      toast.success(`已恢复 ${res.restored} 项数据，即将刷新页面`)
    }
    window.setTimeout(() => location.reload(), res.failed ? 1500 : 600)
  } catch (e) {
    toast.error('导入失败：' + ((e as Error)?.message || String(e)))
    pendingImport.value = false
  } finally {
    restoring.value = false
  }
}

/* ---- 团队协作：加密知识包 + WebDAV 同步 ---- */
const DAV_STORE = 'tl:webdav'
const DAV_FILE = 'tianling-team.tlpack'

const packPassword = ref('')
const packBusy = ref('')
const packFileInput = ref<HTMLInputElement>()
const pendingPack = ref<TeamPack | null>(null)
const packOrigin = ref('')

const dav = reactive<WebDavConfig>({ baseUrl: '', username: '', password: '', dir: 'tianling' })
const davRemote = ref<{ size: number; modified: string } | null>(null)
const davRemoteLoaded = ref(false)
const davRemoteLabel = computed(() => {
  if (!davRemoteLoaded.value) return '未检测'
  const r = davRemote.value
  if (!r) return '远端暂无知识包'
  const d = r.modified ? new Date(r.modified) : null
  const when =
    d && !isNaN(d.getTime())
      ? d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      : ''
  return [formatBytes(r.size), when].filter(Boolean).join(' · ')
})

async function refreshRemote(silent = true) {
  if (!dav.baseUrl.trim()) return
  try {
    davRemote.value = await remoteInfo(dav, DAV_FILE)
    davRemoteLoaded.value = true
  } catch (e) {
    davRemoteLoaded.value = false
    if (!silent) throw e
  }
}

function requirePackPassword(): string | null {
  const pw = packPassword.value.trim()
  if (pw.length < 6) {
    toast.error('请先填写至少 6 位的分享/同步口令')
    return null
  }
  return pw
}

function requireDav(): boolean {
  if (!/^https?:\/\//i.test(dav.baseUrl.trim())) {
    toast.error('WebDAV 地址需以 http:// 或 https:// 开头')
    return false
  }
  return true
}

function davError(e: unknown): string {
  const msg = (e as Error)?.message || String(e)
  if (/HTTP 401|HTTP 403|unauthorized|forbidden/i.test(msg)) {
    return 'WebDAV 认证失败，请检查用户名与应用密码（部分网盘需使用应用专用密码）。'
  }
  if (!isDesktopHost() && /failed to fetch|networkerror|load failed|cors/i.test(msg)) {
    return '浏览器受跨域限制，WebDAV 同步请使用桌面客户端；也可以用「导出/导入知识包」手动同步。'
  }
  return msg
}

async function saveDavConfig(silent = false) {
  const password = dav.password ? await encryptSecret(dav.password) : ''
  localStorage.setItem(
    DAV_STORE,
    JSON.stringify({ baseUrl: dav.baseUrl.trim(), username: dav.username, dir: dav.dir.trim() || 'tianling', password }),
  )
  if (!silent) toast.success('WebDAV 配置已保存')
}

async function loadDavConfig() {
  try {
    const raw = localStorage.getItem(DAV_STORE)
    if (!raw) return
    const obj = JSON.parse(raw) as { baseUrl?: string; username?: string; dir?: string; password?: string }
    dav.baseUrl = obj.baseUrl || ''
    dav.username = obj.username || ''
    dav.dir = obj.dir || 'tianling'
    dav.password = obj.password ? await decryptSecret(obj.password) : ''
    if (dav.baseUrl.trim()) void refreshRemote(true)
  } catch {
    // 配置损坏时保持空白，用户可重新填写
  }
}

async function exportPackFile() {
  const pw = requirePackPassword()
  if (!pw) return
  packBusy.value = 'export'
  try {
    const pack = await buildTeamPack()
    const s = packStats(pack)
    if (!s.docs && !s.skills && !s.workflows) {
      toast.info('当前还没有知识库、技能包或工作流可导出')
      return
    }
    const text = await encryptTeamPack(pack, pw)
    const date = new Date().toISOString().slice(0, 10)
    downloadBlob(`tianling-team-${date}.tlpack`, new Blob([text], { type: 'application/json' }))
    toast.success(`已导出：知识库 ${s.docs} 篇 · 技能 ${s.skills} 个 · 工作流 ${s.workflows} 个`)
  } catch (e) {
    toast.error('导出失败：' + ((e as Error)?.message || String(e)))
  } finally {
    packBusy.value = ''
  }
}

async function onPackFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const pw = requirePackPassword()
  if (!pw) return
  packBusy.value = 'import'
  try {
    pendingPack.value = await decryptTeamPack(await file.text(), pw)
    packOrigin.value = `文件「${file.name}」`
  } catch (err) {
    toast.error((err as Error)?.message || String(err))
  } finally {
    packBusy.value = ''
  }
}

const packImportMsg = computed(() => {
  const p = pendingPack.value
  if (!p) return ''
  const s = packStats(p)
  return (
    `来源：${packOrigin.value}。将用其中的知识库（${s.docs} 篇）、技能包（${s.skills} 个）、` +
    `工作流（${s.workflows} 个）覆盖本地对应数据；会话、记忆、沙箱文件与 API Key 不受影响，完成后自动刷新页面。`
  )
})

async function doImportPack() {
  if (!pendingPack.value) return
  try {
    const n = await applyTeamPack(pendingPack.value)
    toast.success(`已导入 ${n} 项数据，即将刷新页面`)
    pendingPack.value = null
    window.setTimeout(() => location.reload(), 600)
  } catch (e) {
    toast.error('导入失败：' + ((e as Error)?.message || String(e)))
  }
}

async function davTest() {
  if (!requireDav()) return
  packBusy.value = 'dav-test'
  try {
    await testWebdav(dav)
    await saveDavConfig(true)
    await refreshRemote(true)
    toast.success(davRemote.value ? 'WebDAV 连接正常，远端已有知识包' : 'WebDAV 连接正常，远端暂无知识包')
  } catch (e) {
    toast.error(davError(e))
  } finally {
    packBusy.value = ''
  }
}

async function davUpload() {
  const pw = requirePackPassword()
  if (!pw || !requireDav()) return
  packBusy.value = 'dav-up'
  try {
    await saveDavConfig(true)
    const pack = await buildTeamPack()
    const s = packStats(pack)
    if (!s.docs && !s.skills && !s.workflows) {
      toast.info('当前还没有可同步的知识库、技能包或工作流')
      return
    }
    const text = await encryptTeamPack(pack, pw)
    await uploadPack(dav, DAV_FILE, new Blob([text], { type: 'application/json' }))
    await refreshRemote(true)
    toast.success(`已上传：知识库 ${s.docs} 篇 · 技能 ${s.skills} 个 · 工作流 ${s.workflows} 个`)
  } catch (e) {
    toast.error(davError(e))
  } finally {
    packBusy.value = ''
  }
}

async function davDownload() {
  const pw = requirePackPassword()
  if (!pw || !requireDav()) return
  packBusy.value = 'dav-down'
  try {
    await saveDavConfig(true)
    const blob = await downloadPack(dav, DAV_FILE)
    if (!blob) {
      toast.info('远端还没有知识包，请先点「上传到 WebDAV」')
      return
    }
    pendingPack.value = await decryptTeamPack(await blob.text(), pw)
    packOrigin.value = `WebDAV「${DAV_FILE}」`
    await refreshRemote(true)
  } catch (e) {
    toast.error(davError(e))
  } finally {
    packBusy.value = ''
  }
}

function fmtTime(iso: string) {
  if (!iso) return ''
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') close()
}
onMounted(() => {
  void memory.load()
  void loadDavConfig()
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div class="mask" @click.self="close">
      <div class="modal" role="dialog" aria-modal="true" aria-label="设置">
        <header class="modal-head">
          <div class="head-text">
            <h3>设置</h3>
            <p class="sub">推理通道、生成偏好与扩展能力</p>
          </div>
          <button class="ghost close" type="button" @click="close">✕</button>
        </header>

        <div class="modal-main">
          <nav class="nav">
            <button
              v-for="t in tabs"
              :key="t.id"
              type="button"
              :class="{ active: active === t.id }"
              @click="selectTab(t.id)"
            >
              {{ t.label }}
            </button>
          </nav>

          <div class="pane">
            <!-- 路由 -->
            <section v-show="active === 'route'">
              <div class="pane-head">
                <h4>路由模式</h4>
                <p class="hint">决定每次请求走本地还是云端；智能路由会结合任务复杂度与隐私内容自动选择。</p>
              </div>
              <div class="route-grid">
                <button
                  v-for="opt in routeOptions"
                  :key="opt.value"
                  type="button"
                  :class="['route-card', { on: form.routeMode === opt.value }]"
                  @click="form.routeMode = opt.value"
                >
                  <span class="rc-top">
                    <span class="rc-name">{{ opt.label }}</span>
                    <span :class="['rc-state', { ok: opt.ok }]">{{ opt.ok ? '可用' : '未配置' }}</span>
                  </span>
                  <span class="rc-desc">{{ opt.desc }}</span>
                </button>
              </div>
              <p class="hint small">本地未安装模型时，智能路由会自动降级到云端。</p>
            </section>

            <!-- 外观 -->
            <section v-show="active === 'appearance'">
              <div class="pane-head">
                <h4>视觉外观</h4>
                <p class="hint">选择后立即生效并记住；皮肤只改变强调色与底色，不影响数据，深色 / 浅色可与任意皮肤组合。</p>
              </div>
              <div class="appearance-group">
                <span class="label">明暗模式</span>
                <div class="appearance-modes">
                  <button
                    v-for="m in modeOptions"
                    :key="m.id"
                    type="button"
                    :class="['mode-pill', { on: themeMode === m.id }]"
                    @click="setThemeMode(m.id)"
                  >
                    {{ m.label }}
                  </button>
                </div>
              </div>
              <div class="appearance-group">
                <span class="label">皮肤</span>
                <div class="skin-grid">
                  <button
                    v-for="s in SKINS"
                    :key="s.id"
                    type="button"
                    :class="['skin-card', { on: skin === s.id }]"
                    @click="setSkin(s.id)"
                  >
                    <span class="skin-swatch" aria-hidden="true">
                      <i :style="{ background: s.swatch[0] }" />
                      <i :style="{ background: s.swatch[1] }" />
                      <i :style="{ background: s.swatch[2] }" />
                    </span>
                    <span class="skin-name">{{ s.name }}</span>
                    <span class="skin-desc">{{ s.desc }}</span>
                  </button>
                </div>
              </div>
              <p class="hint small">如果插件设置了自定义强调色，会覆盖皮肤的强调色。</p>
            </section>

            <!-- 本地 -->
            <section v-show="active === 'local'">
              <div class="pane-head row">
                <div>
                  <h4>本地推理 · Ollama</h4>
                  <p class="hint">数据不出本机，也不需要 API Key；装好 Ollama 并拉取一个模型即可。</p>
                </div>
                <div class="pane-tools">
                  <button type="button" class="mini" :disabled="ollamaState === 'checking'" @click="checkOllama()">
                    {{ ollamaState === 'checking' ? '检测中…' : '检测本机' }}
                  </button>
                  <span :class="['chip', { ok: ollamaState === 'ok' }]">{{ ollamaLabel }}</span>
                </div>
              </div>
              <p class="hint small">
                没有安装也没关系：先跳过，改用「在线推理」同样可以马上开始。
              </p>
              <div class="fields">
                <label class="field">
                  <span class="label">服务地址</span>
                  <input v-model="form.localBaseUrl" placeholder="/api/ollama" />
                </label>
                <label class="field">
                  <span class="label">对话模型</span>
                  <input v-model="form.localModel" list="local-model-options" placeholder="qwen2.5:7b" />
                  <datalist id="local-model-options">
                    <option v-for="m in ollamaModels" :key="m" :value="m" />
                  </datalist>
                  <span class="field-hint" v-if="ollamaModels.length">检测到 {{ ollamaModels.length }} 个模型，可从列表选择</span>
                </label>
                <label class="field full">
                  <span class="label">向量化模型</span>
                  <input v-model="form.embedModel" placeholder="nomic-embed-text" />
                  <span class="field-hint">留空则使用内置哈希向量，语义检索精度会降低。</span>
                </label>
              </div>
            </section>

            <!-- 云端 -->
            <section v-show="active === 'cloud'">
              <div class="pane-head row">
                <div>
                  <h4>在线推理</h4>
                  <p class="hint">选一个厂家、填入 API Key 就能用；Key 只保存在本机。地址与模型会自动填好，一般不用改。</p>
                </div>
                <span :class="['chip', { ok: cloudReady }]">{{ cloudReady ? '已配置' : '未配置' }}</span>
              </div>

              <div class="providers">
                <button
                  v-for="p in PROVIDER_PRESETS"
                  :key="p.id"
                  type="button"
                  :class="['prov', { on: form.cloudProvider === p.id }]"
                  @click="pickProvider(p)"
                >
                  {{ p.label }}
                </button>
              </div>
              <p v-if="form.cloudProvider === 'claude'" class="hint small">
                Claude 使用 Anthropic 原生 Messages 协议，已通过同源代理转发并启用浏览器直连。
              </p>

              <div class="fields">
                <label class="field">
                  <span class="label">服务地址</span>
                  <input v-model="form.cloudBaseUrl" placeholder="/api/deepseek" />
                </label>
                <label class="field">
                  <span class="label">
                    模型
                    <button
                      type="button"
                      class="mini"
                      :disabled="modelsLoading"
                      @click="loadModels()"
                    >
                      {{ modelsLoading ? '加载中…' : '刷新列表' }}
                    </button>
                  </span>
                  <input v-model="form.cloudModel" list="cloud-model-options" placeholder="deepseek-chat" />
                  <datalist id="cloud-model-options">
                    <option v-for="m in models" :key="m" :value="m" />
                  </datalist>
                  <span class="field-hint" v-if="models.length">{{ models.length }} 个可用模型，可从列表选择或直接输入</span>
                  <span class="field-hint" v-else>填写地址与 Key 后点「刷新列表」，获取当前 API 支持的模型</span>
                </label>
                <label class="field full">
                  <span class="label">API Key</span>
                  <span class="input-wrap">
                    <input
                      v-model="form.cloudApiKey"
                      :type="showKey ? 'text' : 'password'"
                      placeholder="sk-…"
                      autocomplete="off"
                    />
                    <button type="button" class="reveal" @click="showKey = !showKey">
                      {{ showKey ? '隐藏' : '显示' }}
                    </button>
                  </span>
                  <span class="field-hint">Key 仅保存在本浏览器，通过同源代理调用所选厂家。</span>
                </label>
              </div>
            </section>

            <!-- 生成参数 -->
            <section v-show="active === 'generate'">
              <div class="pane-head">
                <h4>生成参数</h4>
                <p class="hint">温度越低越稳定精确，越高越发散有创意。日常办公建议保持「平衡」。</p>
              </div>
              <div class="temp-card">
                <div class="temp-top">
                  <div class="presets">
                    <button
                      v-for="p in presets"
                      :key="p.label"
                      type="button"
                      :class="['preset', { on: isPreset(p.value) }]"
                      @click="form.temperature = p.value"
                    >
                      {{ p.label }}
                    </button>
                  </div>
                  <span class="temp-value">{{ form.temperature.toFixed(1) }}</span>
                </div>
                <input v-model.number="form.temperature" type="range" min="0" max="1.5" step="0.1" class="slider" />
                <div class="slider-scale"><span>精确 0.0</span><span>平衡 0.7</span><span>发散 1.5</span></div>
              </div>
            </section>

            <!-- 网络搜索 -->
            <section v-show="active === 'search'">
              <div class="pane-head">
                <h4>网络搜索</h4>
                <p class="hint">智能体需要联网查资料时使用；可直接调用 DeepSeek 官方联网搜索，或回退到 Bing 网页代理。</p>
              </div>
              <div class="seg">
                <button
                  type="button"
                  :class="{ on: form.searchProvider === 'deepseek' }"
                  @click="form.searchProvider = 'deepseek'"
                >
                  DeepSeek 联网搜索
                </button>
                <button
                  type="button"
                  :class="{ on: form.searchProvider === 'bing' }"
                  @click="form.searchProvider = 'bing'"
                >
                  Bing 网页
                </button>
              </div>
              <label v-if="form.searchProvider === 'deepseek'" class="field">
                <span class="label">DeepSeek 搜索 Key（可选）</span>
                <input
                  v-model="form.searchApiKey"
                  type="password"
                  placeholder="留空则复用在线推理的 DeepSeek Key"
                  autocomplete="off"
                />
                <span class="field-hint">调用 DeepSeek /v1/tools/search，Bearer 鉴权与推理接口一致。</span>
              </label>
              <label v-else class="field">
                <span class="label">Bing 代理地址</span>
                <input v-model="form.searchBaseUrl" placeholder="/api/search" />
              </label>
            </section>

            <!-- 长期记忆 -->
            <section v-show="active === 'memory'">
              <div class="pane-head row">
                <div>
                  <h4>长期记忆</h4>
                  <p class="hint">跨会话记住你的偏好与关键事实：普通对话结束后自动沉淀，随后的对话会自动运用。上限 50 条，超出自动删除最旧。</p>
                </div>
                <button
                  type="button"
                  :class="['switch', { on: memory.enabled }]"
                  :aria-pressed="memory.enabled"
                  @click="memory.setEnabled(!memory.enabled)"
                >
                  <span class="sw-text">{{ memory.enabled ? '已开启' : '已关闭' }}</span>
                  <span class="knob"></span>
                </button>
              </div>

              <div class="mem-add">
                <input
                  v-model="newMemory"
                  placeholder="手动添加一条记忆，如：我是后端工程师，回复尽量附代码示例"
                  maxlength="200"
                  @keydown.enter="addManual"
                />
                <button type="button" :disabled="!newMemory.trim()" @click="addManual">添加</button>
              </div>

              <div class="mem-list-head">
                <span class="mem-count">{{ memory.items.length ? `共 ${memory.items.length} / 50 条` : '暂无记忆' }}</span>
                <button class="ghost mem-clear" type="button" :disabled="!memory.items.length" @click="pendingClear = true">
                  清空全部
                </button>
              </div>
              <ul v-if="memory.items.length" class="mem-list">
                <li v-for="m in memory.items" :key="m.id">
                  <span class="mem-content">{{ m.content }}</span>
                  <span class="mem-meta">
                    <span :class="['mem-badge', m.source]">{{ m.source === 'auto' ? '自动' : '手动' }}</span>
                    <span class="mem-time">{{ fmtTime(m.createdAt) }}</span>
                    <button class="mem-del" type="button" @click="memory.remove(m.id)">删除</button>
                  </span>
                </li>
              </ul>
              <p v-else class="hint small mem-empty">
                暂无记忆。可以手动添加，或开启后正常对话，符合条件的偏好与事实会自动积累。
              </p>

              <ConfirmDialog
                :open="pendingClear"
                title="清空长期记忆"
                :message="`确定清空全部 ${memory.items.length} 条长期记忆？清空后不可恢复。`"
                confirm-text="清空"
                @confirm="confirmClear"
                @cancel="pendingClear = false"
              />
            </section>

            <!-- 数据与备份 -->
            <section v-show="active === 'backup'">
              <div class="pane-head">
                <h4>数据与备份</h4>
                <p class="hint">
                  把全部本地数据（会话、长期记忆、工作记录、工作流、技能包、知识库索引、沙箱文件与设置）导出为一个
                  JSON 备份文件，或从备份文件恢复。
                </p>
              </div>
              <div class="bk-actions">
                <button type="button" class="bk-main" :disabled="exporting || restoring" @click="askExport(true)">
                  导出备份
                </button>
                <button type="button" class="ghost" :disabled="exporting || restoring" @click="askExport(false)">
                  导出（不含 API Key）
                </button>
                <button type="button" :disabled="exporting || restoring" @click="fileInput?.click()">导入备份</button>
              </div>
              <input ref="fileInput" type="file" accept=".json,application/json" class="bk-file" @change="onFile" />
              <ul class="bk-notes">
                <li>
                  「导出备份」在已配置 API Key 时会把 Key 一并写入文件（导出前会再次确认）；「导出（不含 API
                  Key）」剔除两个 Key 但保留其余设置，适合分享或存网盘。
                </li>
                <li>导入会覆盖当前全部数据，操作前建议先导出一份当前备份。</li>
                <li>恢复完成后自动刷新页面；API Key 会以本机密钥重新加密保存。</li>
              </ul>

              <ConfirmDialog
                :open="pendingExport"
                title="导出备份"
                :message="exportMsg"
                confirm-text="导出"
                @confirm="doExport"
                @cancel="pendingExport = false"
              />
              <ConfirmDialog
                :open="pendingImport"
                title="导入备份"
                :message="importMsg"
                confirm-text="导入并覆盖"
                @confirm="doRestore"
                @cancel="pendingImport = false"
              />

              <div class="sub-head">
                <h4>团队协作 · 加密知识包</h4>
                <p class="hint">
                  把知识库、技能包与工作流打包成加密文件，通过网盘或 WebDAV 与同事共享；不含会话、记忆、沙箱文件与 API Key。
                </p>
              </div>
              <div class="fields">
                <label class="field full">
                  <span class="label">分享 / 同步口令</span>
                  <input
                    v-model="packPassword"
                    type="password"
                    placeholder="至少 6 位，双方使用同一口令"
                    autocomplete="new-password"
                  />
                  <span class="field-hint">口令只用于本地加解密，不会上传；丢失后文件无法恢复。</span>
                </label>
              </div>
              <div class="bk-actions">
                <button type="button" class="bk-main" :disabled="!!packBusy" @click="exportPackFile">
                  导出加密知识包
                </button>
                <button type="button" class="ghost" :disabled="!!packBusy" @click="packFileInput?.click()">
                  导入知识包
                </button>
              </div>
              <input
                ref="packFileInput"
                type="file"
                accept=".tlpack,.json,application/json"
                class="bk-file"
                @change="onPackFile"
              />

              <div class="sub-head">
                <h4>WebDAV 同步</h4>
                <p class="hint">
                  适合坚果云等 WebDAV 网盘，手动上传/恢复；建议在桌面客户端使用，浏览器可能受跨域限制。
                </p>
              </div>
              <div class="fields">
                <label class="field full">
                  <span class="label">服务地址</span>
                  <input v-model="dav.baseUrl" placeholder="https://dav.jianguoyun.com/dav" />
                </label>
                <label class="field">
                  <span class="label">用户名</span>
                  <input v-model="dav.username" autocomplete="username" />
                </label>
                <label class="field">
                  <span class="label">密码 / 应用密码</span>
                  <input v-model="dav.password" type="password" autocomplete="current-password" />
                </label>
                <label class="field full">
                  <span class="label">远程目录</span>
                  <input v-model="dav.dir" placeholder="tianling" />
                </label>
              </div>
              <div class="bk-actions">
                <button type="button" class="ghost" :disabled="!!packBusy" @click="davTest">检测连接</button>
                <button type="button" class="ghost" :disabled="!!packBusy" @click="saveDavConfig()">保存配置</button>
                <button type="button" :disabled="!!packBusy" @click="davUpload">上传到 WebDAV</button>
                <button type="button" :disabled="!!packBusy" @click="davDownload">从远端恢复</button>
              </div>
              <p class="hint small">
                远端文件：{{ DAV_FILE }} · {{ davRemoteLabel }}。上传会覆盖远端文件，恢复会覆盖本地知识库/技能包/工作流。
              </p>

              <ConfirmDialog
                :open="!!pendingPack"
                title="导入知识包"
                :message="packImportMsg"
                confirm-text="导入并覆盖"
                @confirm="doImportPack"
                @cancel="pendingPack = null"
              />
            </section>

            <!-- 本机能力（仅桌面端） -->
            <section v-show="active === 'host'">
              <div class="pane-head">
                <h4>本机能力</h4>
                <p class="hint">
                  允许智能体执行本机命令、读写真实文件；Windows 下还可通过内置 MCP 操作桌面。默认关闭，仅桌面客户端可用。
                </p>
              </div>
              <div class="host-modes">
                <button
                  v-for="opt in hostOptions"
                  :key="opt.id"
                  type="button"
                  :class="['host-mode', { on: hostMode === opt.id }]"
                  :disabled="hostBusy"
                  @click="pickHostMode(opt.id)"
                >
                  <b>{{ opt.label }}</b>
                  <span>{{ opt.desc }}</span>
                </button>
              </div>
              <p class="hint host-tip">
                开启后会自动接入内置「Android ADB 模拟器」MCP；Windows 下还会接入「Windows 桌面操作」MCP。ADB 操控需要本机已安装 adb（Android SDK Platform-Tools 或模拟器自带 adb 并加入 PATH，可用环境变量 TIANLING_ADB_PATH 指定），各模拟器端口不同时可让智能体自动探测常见端口。
              </p>
              <ul class="privacy">
                <li><b>命令</b>：PowerShell / CMD 执行，默认 30 秒超时，输出超限会截断。</li>
                <li><b>文件</b>：不提供删除能力；读写与搜索结果有大小/数量上限。</li>
                <li><b>审批</b>：「需审批」模式下命令、桌面与模拟器操作每次弹窗确认；「完全控制」模式下不再逐次确认。</li>
                <li><b>模拟器</b>：通过 adb 操控已连接的手机 / 模拟器，支持自动连接常见端口、安装应用、UI 抓取、点击滑动输入与截屏。</li>
              </ul>
            </section>

            <!-- 关于与更新（仅桌面端） -->
            <section v-show="active === 'about'">
              <div class="pane-head">
                <h4>关于与更新</h4>
                <p class="hint">
                  当前版本 <b>v{{ updates.version || '—' }}</b
                  >。更新从 GitHub Releases 获取，下载完成后可重启安装。
                </p>
              </div>
              <div class="upd-row">
                <span
                  :class="[
                    'badge',
                    updates.status === 'error' ? 'danger' : updates.status === 'downloaded' ? 'jade' : '',
                  ]"
                >
                  {{ updates.statusText }}
                </span>
                <span class="flex1" />
                <button
                  v-if="updates.status === 'downloaded'"
                  class="primary"
                  type="button"
                  @click="installUpdate"
                >
                  立即重启安装
                </button>
                <button v-else class="ghost" type="button" :disabled="updates.busy" @click="checkUpdate">
                  {{ updates.busy ? '请稍候…' : '检查更新' }}
                </button>
              </div>
              <div v-if="updates.status === 'downloading'" class="upd-bar">
                <span :style="{ width: updates.percent + '%' }" />
              </div>
              <ul class="privacy">
                <li><b>更新源</b>：GitHub Releases（sharvey-jan/tianling-agent）。</li>
                <li><b>安装</b>：下载完成后点击「立即重启安装」，应用退出并启动安装程序。</li>
                <li><b>数据</b>：会话、知识库与设置保存在本机，更新不会清空。</li>
                <li><b>注意</b>：安装包未签名，Windows 可能提示“未知发布者”，选择“仍要运行”即可。</li>
              </ul>
            </section>

            <!-- 隐私 -->
            <section v-show="active === 'privacy'">
              <div class="pane-head">
                <h4>隐私与数据</h4>
              </div>
              <ul class="privacy">
                <li><b>配置</b>：API Key、模型与扩展设置仅保存在浏览器 IndexedDB。</li>
                <li><b>文档</b>：知识库解析、分块与检索全部在本机完成，文件不会上传。</li>
                <li><b>云端调用</b>：使用云端推理时仅发送当前任务所需的对话内容。</li>
                <li><b>不做上报</b>：应用不含埋点，配置与对话不会发送到无关服务。</li>
              </ul>
            </section>
          </div>
        </div>

        <footer class="modal-foot">
          <button class="ghost reset" type="button" @click="reset">恢复默认</button>
          <div class="foot-right">
            <button type="button" @click="close">取消</button>
            <button class="primary" type="button" @click="save">保存</button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
  animation: fade-in 0.15s var(--ease-out);
}
@keyframes fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
.modal {
  width: min(820px, calc(100vw - 40px));
  height: min(600px, calc(100vh - 60px));
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: var(--shadow-2);
  overflow: hidden;
  animation: pop-in 0.18s var(--ease-out);
}
@keyframes pop-in {
  from { opacity: 0; transform: translateY(6px) scale(0.99); }
  to { opacity: 1; transform: none; }
}
.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px 12px;
  border-bottom: 1px solid var(--border);
}
.head-text h3 { margin: 0; font-size: 16px; }
.sub { margin: 3px 0 0; color: var(--text-2); font-size: 12px; }
.close { padding: 4px 10px; }

.modal-main { flex: 1; min-height: 0; display: flex; }
.nav {
  width: 156px;
  flex: 0 0 auto;
  padding: 8px 8px;
  border-right: 1px solid var(--border);
  background: var(--bg);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.nav button {
  text-align: left;
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  padding: 6px 12px;
  border-radius: 8px;
  position: relative;
}
.nav button:hover { background: var(--panel-2); color: var(--text); }
.nav button.active {
  background: var(--seal-soft);
  color: var(--seal-text);
  font-weight: 600;
}
.nav button.active::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--seal);
}

.pane { flex: 1; min-width: 0; overflow-y: auto; padding: 18px 22px 24px; }
.pane-head { margin-bottom: 14px; }
.pane-head.row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.pane-tools { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
h4 { margin: 0 0 5px; font-size: 14px; color: var(--text); }
.hint { margin: 0; color: var(--text-2); font-size: 12.5px; line-height: 1.6; }
.hint.small { margin-top: 12px; font-size: 12px; }
.chip {
  flex: 0 0 auto;
  font-size: 11.5px;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--text-2);
  border: 1px dashed var(--border-strong);
}
.chip.ok { color: var(--jade-text); background: var(--jade-soft); border: 1px solid transparent; }

/* 厂家选择 */
.providers { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
.prov {
  font-size: 12.5px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: transparent;
  color: var(--text-2);
}
.prov:hover { color: var(--text); border-color: var(--text-2); }
.prov.on {
  background: var(--seal-soft);
  border-color: var(--seal);
  color: var(--seal-text);
  font-weight: 600;
}

/* 分段选择 */
.seg {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  margin-bottom: 14px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 999px;
}
.seg button {
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  padding: 5px 14px;
  border-radius: 999px;
}
.seg button.on {
  background: var(--panel);
  color: var(--text);
  font-weight: 600;
  box-shadow: var(--shadow-1);
}

/* 路由卡片 */
.route-grid { display: grid; gap: 10px; }
.route-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  text-align: left;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
  transition: border-color 0.15s var(--ease-out), background 0.15s var(--ease-out), box-shadow 0.15s var(--ease-out);
}
.route-card:hover { border-color: var(--border-strong); }
.route-card.on {
  border-color: var(--seal);
  background: var(--seal-soft);
  box-shadow: 0 0 0 3px rgba(192, 53, 31, 0.08);
}
.rc-top { display: flex; align-items: center; justify-content: space-between; }
.rc-name { font-size: 13.5px; font-weight: 600; }
.rc-state { font-size: 11px; color: var(--text-2); }
.rc-state.ok { color: var(--jade-text); }
.rc-desc { font-size: 12px; color: var(--text-2); }
.route-card.on .rc-desc { color: var(--seal-text); }

/* 外观 */
.appearance-group { margin-bottom: 22px; }
.appearance-group > .label { display: block; margin-bottom: 8px; }
.appearance-modes { display: flex; flex-wrap: wrap; gap: 8px; }
.mode-pill {
  padding: 6px 14px;
  border-radius: 999px;
  font-size: 12.5px;
  color: var(--text-2);
}
.mode-pill.on {
  border-color: var(--seal);
  background: var(--seal-soft);
  color: var(--seal-text);
}
.skin-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px;
}
.skin-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 12px;
  border-radius: 12px;
  background: var(--panel);
  text-align: left;
}
.skin-card:hover { border-color: var(--border-strong); }
.skin-card.on {
  border-color: var(--seal);
  box-shadow: 0 0 0 2px var(--seal-soft);
}
.skin-swatch { display: flex; gap: 4px; }
.skin-swatch i {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid rgba(0, 0, 0, 0.08);
}
.skin-name { font-size: 13px; font-weight: 600; color: var(--text); }
.skin-desc { font-size: 11.5px; color: var(--text-2); line-height: 1.5; }

/* 字段 */
.fields { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 12px; }
.field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.field.full { grid-column: 1 / -1; }
.label { font-size: 12.5px; color: var(--text-2); }
.field input { width: 100%; }
.field-hint { font-size: 11.5px; color: var(--text-2); }

.input-wrap { position: relative; display: block; }
.input-wrap input { padding-right: 52px; }
.reveal {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  padding: 4px 8px;
  border-radius: 6px;
}
.reveal:hover { background: var(--panel-2); color: var(--text); }

/* 温度 */
.temp-card {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px 12px;
}
.temp-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.presets { display: flex; gap: 6px; }
.preset {
  font-size: 12px;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: transparent;
  color: var(--text-2);
}
.preset.on {
  background: var(--seal-soft);
  border-color: var(--seal);
  color: var(--seal-text);
  font-weight: 600;
}
.temp-value {
  font-size: 18px;
  font-weight: 600;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.slider { width: 100%; padding: 0; border: none; background: transparent; accent-color: var(--seal); }
.slider-scale {
  display: flex;
  justify-content: space-between;
  margin-top: 6px;
  font-size: 11px;
  color: var(--text-2);
}

/* 模型列表刷新按钮 */
.mini {
  border: none;
  background: transparent;
  color: var(--seal-text);
  font-size: 11.5px;
  padding: 0 4px;
  margin-left: 8px;
}
.mini:hover { text-decoration: underline; }
.mini:disabled { opacity: 0.5; cursor: default; text-decoration: none; }

/* 开关 */
.switch {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg);
  color: var(--text-2);
  font-size: 12px;
}
.switch .knob {
  width: 26px;
  height: 14px;
  border-radius: 999px;
  background: var(--border-strong);
  position: relative;
  transition: background 0.15s var(--ease-out);
}
.switch .knob::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--panel);
  transition: left 0.15s var(--ease-out);
}
.switch.on { color: var(--seal-text); border-color: var(--seal); }
.switch.on .knob { background: var(--seal); }
.switch.on .knob::after { left: 14px; }

/* 长期记忆 */
.mem-add { display: flex; gap: 8px; margin-bottom: 12px; }
.mem-add input { flex: 1; min-width: 0; }
.mem-add button { flex: 0 0 auto; }
.mem-add button:disabled { opacity: 0.5; cursor: default; }
.mem-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.mem-count { font-size: 12px; color: var(--text-2); }
.mem-clear { font-size: 12px; color: var(--text-2); }
.mem-clear:hover:not(:disabled) { color: var(--seal-text); }
.mem-clear:disabled { opacity: 0.4; cursor: default; }
.mem-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mem-list li {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
}
.mem-content { flex: 1; min-width: 0; font-size: 13px; line-height: 1.6; word-break: break-word; color: var(--text); }
.mem-meta { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 8px; }
.mem-badge {
  font-size: 10.5px;
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  color: var(--text-2);
}
.mem-badge.auto { color: var(--jade-text); background: var(--jade-soft); border-color: transparent; }
.mem-badge.manual { color: var(--seal-text); background: var(--seal-soft); border-color: transparent; }
.mem-time { font-size: 11.5px; color: var(--text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.mem-del { font-size: 12px; color: var(--text-2); padding: 2px 6px; border-radius: 6px; }
.mem-del:hover { color: var(--seal-text); background: var(--seal-soft); }
.mem-empty { margin-top: 6px; }

/* 隐私 */
.host-modes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  margin: 4px 0 12px;
}
.host-mode {
  display: flex;
  flex-direction: column;
  gap: 4px;
  text-align: left;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--panel);
}
.host-mode b { font-size: 13px; }
.host-mode span { color: var(--text-2); font-size: 12px; line-height: 1.55; }
.host-mode.on { border-color: var(--seal); background: var(--seal-soft); }
.host-mode:disabled { opacity: 0.6; cursor: progress; }
.host-tip { margin: 0 0 10px; }

.upd-row { display: flex; align-items: center; gap: 10px; margin: 4px 0 10px; flex-wrap: wrap; }
.upd-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--panel-2);
  overflow: hidden;
  margin: 0 0 12px;
}
.upd-bar span { display: block; height: 100%; background: var(--seal); transition: width 0.2s var(--ease-out); }

.privacy { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 10px; color: var(--text-2); font-size: 13px; line-height: 1.65; }
.privacy b { color: var(--text); }

/* 数据与备份 */
.sub-head { margin: 28px 0 12px; padding-top: 20px; border-top: 1px dashed var(--border); }
.sub-head h4 { margin-bottom: 4px; }
.bk-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 16px; }
.bk-actions button { min-height: 36px; }
.bk-main {
  background: var(--seal-soft);
  border-color: var(--seal);
  color: var(--seal-text);
  font-weight: 600;
}
.bk-main:hover:not(:disabled) { background: var(--seal-soft); border-color: var(--seal); }
.bk-file { display: none; }
.bk-notes {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--text-2);
  font-size: 12.5px;
  line-height: 1.6;
}

.modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 20px;
  border-top: 1px solid var(--border);
}
.foot-right { display: flex; gap: 10px; }
.reset { font-size: 12.5px; color: var(--text-2); }

@media (max-width: 640px) {
  .modal-main { flex-direction: column; }
  .nav {
    width: auto;
    flex-direction: row;
    overflow-x: auto;
    border-right: none;
    border-bottom: 1px solid var(--border);
    padding: 8px;
  }
  .nav button { white-space: nowrap; }
  .nav button.active::before { display: none; }
  .fields { grid-template-columns: 1fr; }
}

/* 窄屏（≤820px）：统一宽度 min(92vw, 原宽)；≤640px 的竖排导航规则继续生效 */
@media (max-width: 820px) {
  .modal { width: min(92vw, 820px); }
  .modal-head { padding: 14px 16px 10px; }
  .pane { padding: 14px 16px 20px; }
  .modal-foot { padding: 10px 16px; }
  .switch { min-height: 40px; }
  .nav button { padding: 8px 12px; }
}
</style>
