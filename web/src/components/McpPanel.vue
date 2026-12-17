<script setup lang="ts">
import { ref } from 'vue'
import { useSettingsStore } from '../stores/settings'
import { useToastStore } from '../stores/toast'

interface McpServerForm {
  name: string
  url: string
  description: string
  headers: string
}

const settings = useSettingsStore()
const toast = useToastStore()

function parse(raw: string): McpServerForm[] {
  try {
    const arr = JSON.parse(raw || '[]')
    if (!Array.isArray(arr)) return []
    return arr.map((s: Record<string, unknown>) => ({
      name: String(s?.name ?? ''),
      url: String(s?.url ?? ''),
      description: String(s?.description ?? ''),
      headers: s?.headers && typeof s.headers === 'object' ? JSON.stringify(s.headers) : '',
    }))
  } catch {
    return []
  }
}

const servers = ref<McpServerForm[]>(parse(settings.config?.mcpServers ?? ''))
const saving = ref(false)

function add() {
  servers.value.push({ name: '', url: '', description: '', headers: '' })
}

function remove(i: number) {
  servers.value.splice(i, 1)
}

function validate(): string {
  for (const s of servers.value) {
    if (!s.url.trim() && !s.name.trim()) continue
    const url = s.url.trim()
    if (!/^https?:\/\//i.test(url) && !url.startsWith('/api/')) {
      return `服务「${s.name || '未命名'}」地址需以 http(s):// 或 /api/ 开头`
    }
    if (s.headers.trim()) {
      try {
        const h = JSON.parse(s.headers)
        if (!h || typeof h !== 'object' || Array.isArray(h)) return '请求头需为 JSON 对象'
      } catch {
        return '请求头不是合法 JSON'
      }
    }
  }
  return ''
}

function serialize(): string {
  const out = servers.value
    .filter((s) => s.url.trim())
    .map((s) => {
      const item: Record<string, unknown> = {
        name: s.name.trim() || s.url.trim(),
        url: s.url.trim(),
      }
      if (s.description.trim()) item.description = s.description.trim()
      if (s.headers.trim()) item.headers = JSON.parse(s.headers)
      return item
    })
  return out.length ? JSON.stringify(out) : ''
}

async function save() {
  const err = validate()
  if (err) {
    toast.error(err)
    return
  }
  const base = settings.config
  if (!base) {
    toast.error('内核尚未就绪，请稍后再试')
    return
  }
  saving.value = true
  try {
    await settings.save({ ...base, mcpServers: serialize() })
    toast.success('MCP 配置已保存')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="page">
    <header class="head">
      <div>
        <h2 class="display">MCP 服务</h2>
      </div>
      <button class="primary" :disabled="saving" @click="save">保存配置</button>
    </header>

    <div class="body">
      <div class="list">
        <div v-for="(s, i) in servers" :key="i" class="card">
          <span class="ico">🔌</span>
          <div class="main">
            <div class="row">
              <input v-model="s.name" placeholder="MCP 名称，如 weather" />
              <button class="ghost del" @click="remove(i)">移除</button>
            </div>
            <input v-model="s.description" placeholder="功能介绍，如：查询城市天气" />
            <input v-model="s.url" placeholder="https://example.com/mcp" />
            <input
              v-model="s.headers"
              placeholder='请求头（可选，JSON），如 {"Authorization":"Bearer ..."}'
            />
          </div>
        </div>

        <div v-if="!servers.length" class="empty">
          <p><b>还没有 MCP 服务</b></p>
          <p>添加支持 Streamable HTTP 的 MCP 服务地址，智能体就能调用它提供的工具。</p>
          <p>不添加也能正常使用，需要更多工具时再来加。</p>
        </div>

        <button class="ghost add" @click="add">+ 添加 MCP 服务</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.page { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 15px clamp(20px, 4vw, 40px);
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--panel) 72%, transparent);
  backdrop-filter: blur(10px);
}
.head h2 { margin: 0; font-size: 18px; }
.sub { margin: 4px 0 0; color: var(--text-2); font-size: 12.5px; line-height: 1.6; }

.body {
  flex: 1;
  overflow-y: auto;
  padding: 20px clamp(20px, 4vw, 40px);
  display: flex;
  flex-direction: column;
  gap: 14px;
  align-content: start;
}
.list { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.card {
  display: flex;
  gap: 11px;
  padding: 12px 13px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow-1);
}
.ico {
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 10px;
  font-size: 15px;
  background: var(--seal-soft);
}
.main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.row { display: flex; gap: 8px; align-items: center; }
.row input { flex: 1; min-width: 0; }
.del { flex: 0 0 auto; font-size: 12px; padding: 5px 9px; color: var(--text-2); }
.del:hover { color: var(--seal); }
.add { align-self: flex-start; font-size: 12.5px; padding: 6px 12px; }
.empty {
  padding: 26px 20px;
  text-align: center;
  color: var(--text-2);
  border: 1px dashed var(--border-strong);
  border-radius: 12px;
  font-size: 13px;
}
.empty p { margin: 4px 0; }
.empty b { color: var(--text); }
</style>
