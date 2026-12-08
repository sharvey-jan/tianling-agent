<script setup lang="ts">
import { ref, watch } from 'vue'
import { useKbStore } from '../stores/kb'
import { useSettingsStore } from '../stores/settings'
import { extractPdfText } from '../utils/pdf'
import ThemeToggle from './ThemeToggle.vue'

const kb = useKbStore()
const settings = useSettingsStore()
const fileInput = ref<HTMLInputElement>()

// 面板可能先于 WASM 内核挂载：就绪后再刷新一次，避免停在「知识库为空」
watch(
  () => settings.ready,
  (ready) => {
    if (ready) kb.refresh()
  },
  { immediate: true },
)

function pickFiles() {
  fileInput.value?.click()
}
async function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files?.length) {
    await kb.ingestFiles(Array.from(input.files))
  }
  input.value = ''
}
function fmtSize(n: number) {
  return n > 10000 ? `${(n / 10000).toFixed(1)} 万字` : `${n} 字`
}
function fmtTime(iso: string) {
  return iso.replace('T', ' ').slice(0, 16)
}
const progress = () => (kb.ingestTotal ? Math.round((kb.ingestDone / kb.ingestTotal) * 100) : 0)
</script>

<template>
  <section class="kb">
    <header class="kb-head">
      <h2 class="display">本地知识库</h2>
      <span v-if="kb.stats" class="badge jade">
        {{ kb.stats.docs }} 文档 · {{ kb.stats.chunks }} 分块 ·
        {{ kb.stats.embedded ? '已向量化' : '纯关键词索引' }}
      </span>
      <span class="spacer" />
      <div class="kb-search">
        <input v-model="kb.searchQuery" placeholder="检索本地知识库…" @keydown.enter="kb.search()" />
        <button :disabled="kb.searching" @click="kb.search()">检索</button>
      </div>
      <input ref="fileInput" type="file" multiple accept=".txt,.md,.markdown,.csv,.tsv,.json,.log,.docx,.xlsx,.xlsm,.xls,.pptx,.pdf" hidden @change="onFiles" />
      <button class="primary" :disabled="kb.ingesting || !settings.ready" @click="pickFiles">
        {{ kb.ingesting ? '索引中…' : '+ 添加文档' }}
      </button>
      <ThemeToggle />
    </header>

    <div v-if="kb.ingesting" class="ingest">
      <div class="ingest-row">
        <span>{{ kb.ingestCurrent }}</span>
        <span class="muted">{{ kb.ingestDone }}/{{ kb.ingestTotal }}</span>
        <button class="ghost ingest-cancel" type="button" @click="kb.cancelIngest()">
          {{ kb.cancelRequested ? '正在取消…' : '取消' }}
        </button>
      </div>
      <div class="progress-track"><div class="progress-fill" :style="{ width: progress() + '%' }" /></div>
    </div>

    <div :class="['kb-body', { 'has-results': kb.searchHits.length }]">
      <div class="doc-list">
        <div v-if="!kb.docs.length" class="empty-tip">
          <p><b>知识库为空</b></p>
          <p>添加 txt / md / csv / docx / xlsx（含旧版 xls）/ pptx / pdf 文档，解析与索引全部在浏览器内完成，文件不会上传。</p>
          <p class="muted">也可以先跳过，直接去对话里提问。</p>
        </div>
        <div v-for="d in kb.docs" :key="d.id" class="doc">
          <div class="doc-info">
            <div class="doc-name">{{ d.name }}</div>
            <div class="doc-meta">{{ d.chunks }} 分块 · {{ fmtSize(d.chars) }} · {{ fmtTime(d.createdAt) }}</div>
          </div>
          <span :class="['badge', d.embedded ? 'jade' : '']">{{ d.embedded ? '向量+关键词' : '关键词' }}</span>
          <button class="ghost" @click="kb.removeDoc(d.id)">删除</button>
        </div>
      </div>

      <div v-if="kb.searchHits.length" class="search-results">
        <h3>检索结果</h3>
        <div v-for="h in kb.searchHits" :key="h.chunk.id" class="hit">
          <div class="hit-meta">
            <span class="badge">{{ h.doc }}</span>
            <span class="score">得分 {{ h.score.toFixed(3) }}</span>
          </div>
          <p class="hit-text">{{ h.chunk.text.slice(0, 220) }}{{ h.chunk.text.length > 220 ? '…' : '' }}</p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.kb { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.kb-head {
  display: flex; align-items: center; gap: 10px;
  padding: 15px 26px; border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--panel) 72%, transparent);
  backdrop-filter: blur(10px);
}
.kb-head h2 { font-size: 18px; margin: 0; }
.spacer { flex: 1; }
.ingest { padding: 10px 26px; background: var(--jade-soft); }
.ingest-row { display: flex; align-items: center; gap: 10px; font-size: 12.5px; margin-bottom: 6px; }
.ingest-row > span:first-child {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ingest-cancel { flex: 0 0 auto; padding: 2px 10px; min-height: 24px; font-size: 11.5px; }
.muted { color: var(--text-2); }
.kb-body { flex: 1; overflow-y: auto; padding: 20px 26px; display: grid; grid-template-columns: 1fr; gap: 18px; align-content: start; }
.kb-body.has-results { grid-template-columns: 1fr 360px; }
.kb-search { display: flex; gap: 8px; flex: 0 1 320px; min-width: 200px; }
.kb-search input { flex: 1; min-width: 0; padding: 6px 12px; }
.doc-list { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.doc {
  display: flex; align-items: center; gap: 10px;
  background: var(--panel); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 11px 16px; box-shadow: var(--shadow-1);
  transition: transform 0.15s var(--ease-out), box-shadow 0.15s var(--ease-out), border-color 0.15s var(--ease-out);
}
.doc:hover { transform: translateY(-1px); box-shadow: var(--shadow-2); border-color: var(--border-strong); }
.doc-info { flex: 1; min-width: 0; }
.doc-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.doc-meta { font-size: 12px; color: var(--text-2); }
.search-results {
  background: var(--panel); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 16px; box-shadow: var(--shadow-1);
  position: sticky; top: 0;
}
.search-results h3 { margin: 0 0 10px; font-size: 14px; }
.hit { border-top: 1px dashed var(--border-strong); margin-top: 10px; padding-top: 10px; }
.hit-meta { display: flex; align-items: center; gap: 8px; }
.score { font-size: 12px; color: var(--text-2); }
.hit-text { margin: 6px 0 0; font-size: 12.5px; color: var(--text-2); white-space: pre-wrap; }

/* 窄屏（≤820px）：检索结果并入单列，头部允许换行 */
@media (max-width: 820px) {
  .kb-head { flex-wrap: wrap; padding: 12px 16px; }
  .kb-search { flex: 1 1 220px; }
  .ingest { padding: 10px 16px; }
  .kb-body { padding: 14px 16px; }
  .kb-body.has-results { grid-template-columns: 1fr; }
  .search-results { position: static; }
  .doc { padding: 10px 12px; }
}
</style>
