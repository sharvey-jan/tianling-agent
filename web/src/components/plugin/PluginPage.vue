<script setup lang="ts">
/**
 * 侧栏插件页容器：按 pluginId + pageId 从 store 的 navPages 中定位页面，渲染页头与 PluginHost。
 * 页面不存在（插件停用/移除、id 变化）时显示空态；onErrorCaptured 隔离插件渲染异常，
 * 只在本页展示错误信息，不拖垮宿主（返回 false 阻止继续冒泡）。
 */
import { computed, onErrorCaptured, ref, watch } from 'vue'
import { usePluginStore } from '../../stores/plugins'
import PluginHost from './PluginHost.vue'
import PluginIcon from './PluginIcon.vue'

const props = defineProps<{ pluginId: string; pageId: string }>()

const plugins = usePluginStore()

const page = computed(
  () => plugins.navPages.find((p) => p.pluginId === props.pluginId && p.id === props.pageId) ?? null,
)
const manifest = computed(
  () => plugins.enabledManifests.find((m) => m.id === props.pluginId) ?? null,
)

/* ---- 插件渲染异常隔离：只影响本页面，不拖垮宿主 ---- */
const errorMsg = ref('')
onErrorCaptured((err) => {
  errorMsg.value = err instanceof Error ? err.message : String(err)
  return false
})
watch(
  () => [props.pluginId, props.pageId],
  () => {
    errorMsg.value = ''
  },
)
</script>

<template>
  <section class="page">
    <template v-if="page && manifest">
      <header class="head">
        <div class="head-main">
          <h2 class="display">{{ page.title }}</h2>
          <div class="meta">
            <span class="badge brand tiny">插件</span>
            <span class="plugin-name" :title="manifest.name">
              <PluginIcon :name="manifest.icon" :size="13" />
              <span>{{ manifest.name }} · v{{ manifest.version }}</span>
            </span>
          </div>
        </div>
      </header>

      <div class="content">
        <div v-if="errorMsg" class="error-tip">
          <p><b>插件运行出错</b></p>
          <p class="err">{{ errorMsg }}</p>
        </div>
        <PluginHost v-else :plugin-id="pluginId" :manifest="manifest" :ui="page.ui" />
      </div>
    </template>

    <div v-else class="empty-tip">
      <div>
        <p class="empty-title">插件页面不存在或已被卸载</p>
        <p class="sub">插件可能已停用、移除，或页面 id 已变化。</p>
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
.head-main { min-width: 0; }
.meta { display: flex; align-items: center; gap: 8px; margin-top: 5px; min-width: 0; }
.plugin-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--text-2);
  font-size: 12px;
}
.plugin-name span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.badge.tiny { font-size: 11px; padding: 2px 8px; flex: 0 0 auto; }
.content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px clamp(20px, 4vw, 40px) 24px;
}
.error-tip {
  padding: 16px 18px;
  border: 1px solid var(--seal);
  background: var(--seal-soft);
  border-radius: var(--radius);
  color: var(--text);
}
.error-tip p { margin: 0; }
.error-tip .err { margin-top: 6px; color: var(--seal-text); font-size: 12.5px; word-break: break-word; }
.empty-tip {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 40px 20px;
  text-align: center;
}
.empty-title { margin: 0; font-size: 15px; color: var(--text); }
.empty-tip .sub { margin: 6px 0 0; color: var(--text-2); font-size: 12.5px; }
</style>
