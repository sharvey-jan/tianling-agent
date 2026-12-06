<script setup lang="ts">
/**
 * 插件 UI 分发器：type === 'blocks' 交给 PluginBlocks（无脚本的声明式渲染），
 * type === 'html' 交给 PluginFrame（sandbox iframe 承载自定义 HTML/JS）。
 * 维护方只需在 manifest 的 ui.type 上做一次选择，具体渲染与安全边界由对应子组件负责。
 */
import PluginBlocks from './PluginBlocks.vue'
import PluginFrame from './PluginFrame.vue'
import type { PluginManifest, PluginUI } from '../../plugins/types'

defineProps<{ pluginId: string; manifest: PluginManifest; ui: PluginUI }>()
</script>

<template>
  <PluginBlocks v-if="ui.type === 'blocks'" :blocks="ui.blocks ?? []" :plugin-id="pluginId" />
  <PluginFrame
    v-else-if="ui.type === 'html' && ui.html"
    :plugin-id="pluginId"
    :manifest="manifest"
    :ui="ui"
  />
  <div v-else class="empty-tip">该插件没有可展示的内容</div>
</template>
