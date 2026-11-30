<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useArtifactStore, downloadArtifact } from '../stores/artifacts'
import { renderMarkdown } from '../utils/md'
import ConfirmDialog from './ConfirmDialog.vue'

const artifacts = useArtifactStore()
const editing = ref(false)
const draft = ref('')
const pendingDelete = ref(false)

const active = computed(() => artifacts.active)

watch(
  () => artifacts.openId,
  () => {
    editing.value = false
  },
)

function startEdit() {
  if (!active.value) return
  draft.value = active.value.content
  editing.value = true
}
function saveEdit() {
  if (active.value) artifacts.update(active.value.id, draft.value)
  editing.value = false
}
function remove() {
  if (active.value) pendingDelete.value = true
}
function confirmRemove() {
  if (active.value) artifacts.remove(active.value.id)
  pendingDelete.value = false
}
function renameActive(e: Event) {
  if (active.value) artifacts.rename(active.value.id, (e.target as HTMLInputElement).value)
}
</script>

<template>
  <Teleport to="body">
    <div v-if="artifacts.visible" class="canvas-mask" @click.self="artifacts.close()">
      <aside class="canvas">
        <header class="canvas-head">
          <div class="canvas-title">
            <span class="canvas-ico">工作记录</span>
            <input
              v-if="active"
              class="title-input"
              :value="active.title"
              @change="renameActive($event)"
            />
          </div>
          <button class="ghost close-btn" @click="artifacts.close()">✕</button>
        </header>

        <div class="canvas-body">
          <nav class="canvas-list">
            <div
              v-for="a in artifacts.items"
              :key="a.id"
              :class="['list-item', { active: a.id === artifacts.openId }]"
              @click="artifacts.openId = a.id"
            >
              <span class="li-title">{{ a.title }}</span>
            </div>
            <div v-if="!artifacts.items.length" class="list-empty">暂无记录</div>
          </nav>

          <section v-if="active" class="canvas-main">
            <div class="canvas-toolbar">
              <template v-if="editing">
                <button class="primary" @click="saveEdit">保存</button>
                <button class="ghost" @click="editing = false">取消</button>
              </template>
              <template v-else>
                <button @click="startEdit">编辑</button>
                <button @click="downloadArtifact(active.title, active.content)">导出 .md</button>
                <button class="danger" @click="remove">删除</button>
              </template>
            </div>
            <textarea v-if="editing" v-model="draft" class="editor" spellcheck="false" />
            <article v-else class="preview md-body" v-html="renderMarkdown(active.content)" />
          </section>
          <section v-else class="canvas-main empty-tip">
            <p>从左侧选择记录，或在对话中对「最终成果」点击“打开工作记录”。</p>
          </section>
        </div>
      </aside>
    </div>
  </Teleport>

  <ConfirmDialog
    :open="pendingDelete"
    title="删除文档"
    :message="`确定删除「${active?.title ?? ''}」？删除后不可恢复。`"
    @confirm="confirmRemove"
    @cancel="pendingDelete = false"
  />
</template>

<style scoped>
.canvas-mask {
  position: fixed;
  inset: 0;
  background: var(--modal-mask);
  z-index: 60;
  display: flex;
  justify-content: flex-end;
}
.canvas {
  width: min(760px, 92vw);
  background: var(--panel);
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  animation: slide-in-right 0.18s ease;
}
@keyframes slide-in-right {
  from { transform: translateX(30px); opacity: 0.4; }
  to { transform: translateX(0); opacity: 1; }
}
.canvas-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
.canvas-title { flex: 1; display: flex; align-items: center; gap: 10px; min-width: 0; }
.canvas-ico { font-size: 13.5px; font-weight: 600; color: var(--text); white-space: nowrap; }
.title-input {
  flex: 1;
  min-width: 0;
  padding: 4px 8px;
  font-size: 13px;
}
.close-btn { padding: 4px 10px; }
.canvas-body { flex: 1; min-height: 0; display: flex; }
.canvas-list {
  width: 168px;
  flex: 0 0 auto;
  border-right: 1px solid var(--border);
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.list-item {
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 12.5px;
  color: var(--text-2);
  cursor: pointer;
  border: 1px solid transparent;
}
.list-item:hover { background: var(--panel-2); }
.list-item.active {
  background: var(--seal-soft);
  color: var(--seal-text);
  border-color: var(--seal);
}
.li-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.list-empty { color: var(--text-2); font-size: 12px; text-align: center; padding: 16px 0; }
.canvas-main { flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 12px 16px; }
.canvas-toolbar { display: flex; gap: 8px; margin-bottom: 10px; }
.canvas-toolbar .danger { color: var(--seal); border-color: var(--seal); }
.editor {
  flex: 1;
  min-height: 0;
  resize: none;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 13px;
  line-height: 1.6;
}
.preview {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  font-size: 13.5px;
  line-height: 1.7;
}
.preview :deep(h1), .preview :deep(h2), .preview :deep(h3) { margin: 14px 0 8px; line-height: 1.3; }
.preview :deep(p) { margin: 8px 0; }
.preview :deep(ul), .preview :deep(ol) { padding-left: 22px; margin: 8px 0; }
.preview :deep(code) {
  background: var(--panel-2);
  border-radius: 4px;
  padding: 1px 5px;
  font-size: 12.5px;
}
.preview :deep(pre) {
  background: var(--panel-2);
  border-radius: 8px;
  padding: 10px 12px;
  overflow-x: auto;
}
.preview :deep(pre code) { background: transparent; padding: 0; }
.preview :deep(table) { border-collapse: collapse; margin: 10px 0; width: 100%; }
.preview :deep(th), .preview :deep(td) { border: 1px solid var(--border); padding: 6px 10px; font-size: 13px; }
.preview :deep(blockquote) {
  border-left: 3px solid var(--seal);
  margin: 8px 0;
  padding: 2px 12px;
  color: var(--text-2);
}
</style>
