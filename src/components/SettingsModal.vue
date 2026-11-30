<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useSettingsStore } from '../stores/settings'
import { useToastStore } from '../stores/toast'
import type { LLMConfig } from '../api/tianling'
import { PROVIDER_PRESETS, type ProviderPreset } from '../utils/providers'

const settings = useSettingsStore()
const toast = useToastStore()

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
  { id: 'local', label: '本地推理' },
  { id: 'cloud', label: '在线推理' },
  { id: 'generate', label: '生成参数' },
  { id: 'search', label: '网络搜索' },
  { id: 'privacy', label: '隐私与数据' },
]
const active = ref('route')
const showKey = ref(false)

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
      .map((m: any) => (typeof m === 'string' ? m : m?.id || m?.name))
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
}

const localReady = computed(() => !!form.localModel.trim() && !!form.localBaseUrl.trim())
const cloudReady = computed(() => !!form.cloudApiKey.trim() && !!form.cloudModel.trim())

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

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') close()
}
onMounted(() => {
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

            <!-- 本地 -->
            <section v-show="active === 'local'">
              <div class="pane-head row">
                <div>
                  <h4>本地推理 · Ollama</h4>
                  <p class="hint">数据不出本机；需要先启动 Ollama 并拉取对话模型。</p>
                </div>
                <span :class="['chip', { ok: localReady }]">{{ localReady ? '已配置' : '未配置' }}</span>
              </div>
              <div class="fields">
                <label class="field">
                  <span class="label">服务地址</span>
                  <input v-model="form.localBaseUrl" placeholder="/api/ollama" />
                </label>
                <label class="field">
                  <span class="label">对话模型</span>
                  <input v-model="form.localModel" placeholder="qwen2.5:7b" />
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
                  <p class="hint">选择常见大模型厂家，会自动填入代理地址与默认模型，可再手动修改。</p>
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
  padding: 10px 8px;
  border-right: 1px solid var(--border);
  background: var(--bg);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nav button {
  text-align: left;
  border: none;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  padding: 8px 12px;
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

/* 隐私 */
.privacy { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 10px; color: var(--text-2); font-size: 13px; line-height: 1.65; }
.privacy b { color: var(--text); }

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
</style>
