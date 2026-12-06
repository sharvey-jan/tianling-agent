<script setup lang="ts">
/**
 * 插件图标：只渲染 PLUGIN_ICON_NAMES 白名单内的内置 SVG，未知名称回退到 'sparkles'。
 * 图标以 path 字符串内联，避免加载外部资源；白名单与类型定义保持同一来源（plugins/types.ts）。
 */
import { computed } from 'vue'
import { PLUGIN_ICON_NAMES, type PluginIconName } from '../../plugins/types'

const props = withDefaults(defineProps<{ name?: string; size?: number }>(), { size: 16 })

const ICONS: Record<PluginIconName, string> = {
  sparkles:
    '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9Z"/>',
  list:
    '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  terminal: '<path d="m5 7 5 5-5 5"/><path d="M13 17h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  book:
    '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>',
  chart: '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>',
  wand:
    '<path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72Z"/><path d="m14 7 3 3"/><path d="M5 6v4"/><path d="M19 14v4"/><path d="M10 2v2"/><path d="M7 8H3"/><path d="M21 16h-4"/><path d="M11 3H9"/>',
}

const iconName = computed<PluginIconName>(() => {
  if (props.name && (PLUGIN_ICON_NAMES as readonly string[]).includes(props.name)) {
    return props.name as PluginIconName
  }
  return 'sparkles'
})
</script>

<template>
  <svg
    class="plugin-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    v-html="ICONS[iconName]"
  />
</template>

<style scoped>
.plugin-icon {
  display: block;
  flex: 0 0 auto;
}
</style>
