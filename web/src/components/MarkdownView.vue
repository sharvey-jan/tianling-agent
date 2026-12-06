<script setup lang="ts">
/**
 * 只读 Markdown 渲染视图：用于文件查看弹窗等场景。
 * 复用 utils/md 的 marked + 消毒，不启用 codeTools（当前容器没有代码块按钮的事件委托）。
 */
import { computed } from 'vue'
import { renderMarkdown } from '../utils/md'

const props = defineProps<{ content: string }>()

const html = computed(() => renderMarkdown(props.content ?? ''))
</script>

<template>
  <div class="md-view" v-html="html" />
</template>

<style scoped>
.md-view {
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--text);
  word-break: break-word;
}
.md-view :deep(p) { margin: 8px 0; }
.md-view :deep(h1),
.md-view :deep(h2),
.md-view :deep(h3),
.md-view :deep(h4) {
  margin: 16px 0 8px;
  font-family: var(--font-display);
  line-height: 1.4;
}
.md-view :deep(h1) { font-size: 20px; }
.md-view :deep(h2) { font-size: 17px; }
.md-view :deep(h3) { font-size: 15px; }
.md-view :deep(ul),
.md-view :deep(ol) { margin: 8px 0; padding-left: 22px; }
.md-view :deep(li) { margin: 3px 0; }
.md-view :deep(blockquote) {
  margin: 10px 0;
  padding: 6px 12px;
  border-left: 3px solid var(--border-strong);
  color: var(--text-2);
  background: var(--panel-2);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
}
.md-view :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--panel-2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
}
.md-view :deep(pre) {
  margin: 10px 0;
  padding: 10px 12px;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  font-size: 12.5px;
  line-height: 1.6;
}
.md-view :deep(pre code) { padding: 0; background: transparent; }
.md-view :deep(table) { border-collapse: collapse; margin: 10px 0; width: 100%; }
.md-view :deep(th),
.md-view :deep(td) { border: 1px solid var(--border); padding: 6px 9px; font-size: 12.5px; text-align: left; }
.md-view :deep(th) { background: var(--panel-2); font-weight: 600; }
.md-view :deep(a) { color: var(--seal-text); }
.md-view :deep(img) { max-width: 100%; border-radius: var(--radius-sm); }
.md-view :deep(hr) { border: none; border-top: 1px solid var(--border); margin: 14px 0; }
</style>
