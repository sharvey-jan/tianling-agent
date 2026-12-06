<script setup lang="ts">
/**
 * 悬浮窗插件容器：拖动标题栏移动、右下角手柄缩放（尺寸 240–720），支持最小化与本会话关闭。
 * 层级约定统一使用 z-index 65，低于全局弹窗；位置/尺寸仅保存在本会话内，不持久化（刷新后回到初始位置）。
 * 关闭只是本会话内从视图隐藏（插件仍启用），状态不持久化，刷新页面后重新显示。
 */
import { computed, reactive, watch } from 'vue'
import { usePluginStore } from '../../stores/plugins'
import type { PluginFloating, PluginManifest } from '../../plugins/types'
import PluginHost from './PluginHost.vue'
import PluginIcon from './PluginIcon.vue'

type FloatingItem = PluginFloating & { pluginId: string }

interface WinState {
  x: number
  y: number
  w: number
  h: number
  min: boolean
  closed: boolean
}

const plugins = usePluginStore()

const items = computed(() => plugins.floating as FloatingItem[])
const manifests = computed<Record<string, PluginManifest>>(() => {
  const out: Record<string, PluginManifest> = {}
  for (const m of plugins.enabledManifests) out[m.id] = m
  return out
})

/** 本会话内的窗口状态：位置 / 尺寸 / 折叠 / 关闭（关闭只隐藏，不卸载插件）。 */
const wins = reactive<Record<string, WinState>>({})

const keyOf = (item: { pluginId: string; id: string }) => `${item.pluginId}:${item.id}`
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)))

function initState(item: FloatingItem, index: number) {
  const w = clamp(item.width ?? 320, 240, 720)
  const h = clamp(item.height ?? 360, 240, 720)
  const x = item.x ?? 24 + index * 24
  const y = item.y ?? 24 + index * 24
  const maxX = Math.max(0, window.innerWidth - w)
  const maxY = Math.max(0, window.innerHeight - h)
  return { x: clamp(x, 0, maxX), y: clamp(y, 0, maxY), w, h, min: false, closed: false }
}

watch(
  items,
  (list) => {
    list.forEach((item, index) => {
      const key = keyOf(item)
      if (!wins[key]) wins[key] = initState(item, index)
    })
  },
  { immediate: true },
)

const visible = computed(() =>
  items.value.filter((item) => {
    const state = wins[keyOf(item)]
    return !!state && !state.closed && !!manifests.value[item.pluginId]
  }),
)

function winStyle(item: FloatingItem) {
  const s = wins[keyOf(item)]
  if (!s) return {}
  return {
    left: `${s.x}px`,
    top: `${s.y}px`,
    width: `${s.w}px`,
    height: s.min ? 'auto' : `${s.h}px`,
  }
}

function isMin(item: FloatingItem) {
  return !!wins[keyOf(item)]?.min
}

function toggleMin(item: FloatingItem) {
  const s = wins[keyOf(item)]
  if (s) s.min = !s.min
}

function closeWin(item: FloatingItem) {
  const s = wins[keyOf(item)]
  if (s) s.closed = true
}

/* ---- 拖动：pointer capture + 视口边界限制 ---- */
let drag: { key: string; startX: number; startY: number; origX: number; origY: number } | null = null

function onDragStart(e: PointerEvent, key: string) {
  if ((e.target as HTMLElement).closest('button')) return
  const s = wins[key]
  if (!s) return
  drag = { key, startX: e.clientX, startY: e.clientY, origX: s.x, origY: s.y }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

function onDragMove(e: PointerEvent) {
  if (!drag) return
  const s = wins[drag.key]
  if (!s) return
  const maxX = Math.max(0, window.innerWidth - s.w)
  const maxY = Math.max(0, window.innerHeight - s.h)
  s.x = clamp(drag.origX + e.clientX - drag.startX, 0, maxX)
  s.y = clamp(drag.origY + e.clientY - drag.startY, 0, maxY)
}

function onDragEnd(e: PointerEvent) {
  drag = null
  const el = e.currentTarget as HTMLElement
  if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId)
}

/* ---- 缩放：右下角手柄，宽高 240–720 ---- */
let resize: { key: string; startX: number; startY: number; origW: number; origH: number } | null = null

function onResizeStart(e: PointerEvent, key: string) {
  const s = wins[key]
  if (!s) return
  resize = { key, startX: e.clientX, startY: e.clientY, origW: s.w, origH: s.h }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

function onResizeMove(e: PointerEvent) {
  if (!resize) return
  const s = wins[resize.key]
  if (!s) return
  s.w = clamp(resize.origW + e.clientX - resize.startX, 240, 720)
  s.h = clamp(resize.origH + e.clientY - resize.startY, 240, 720)
  s.x = Math.min(s.x, Math.max(0, window.innerWidth - s.w))
  s.y = Math.min(s.y, Math.max(0, window.innerHeight - s.h))
}

function onResizeEnd(e: PointerEvent) {
  resize = null
  const el = e.currentTarget as HTMLElement
  if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId)
}
</script>

<template>
  <section
    v-for="item in visible"
    :key="keyOf(item)"
    class="pf-win"
    :class="{ min: isMin(item) }"
    :style="winStyle(item)"
  >
    <header
      class="pf-head"
      @pointerdown="onDragStart($event, keyOf(item))"
      @pointermove="onDragMove"
      @pointerup="onDragEnd"
      @pointercancel="onDragEnd"
    >
      <PluginIcon :name="manifests[item.pluginId]?.icon" :size="15" />
      <span class="pf-title" :title="item.title">{{ item.title }}</span>
      <span class="pf-acts">
        <button
          class="pf-btn"
          type="button"
          :title="isMin(item) ? '展开' : '最小化'"
          @pointerdown.stop
          @click="toggleMin(item)"
        >
          {{ isMin(item) ? '▢' : '—' }}
        </button>
        <button class="pf-btn" type="button" title="关闭（本会话隐藏）" @pointerdown.stop @click="closeWin(item)">
          ✕
        </button>
      </span>
    </header>

    <div v-show="!isMin(item)" class="pf-body">
      <PluginHost
        :plugin-id="item.pluginId"
        :manifest="manifests[item.pluginId]"
        :ui="item.ui"
      />
    </div>

    <span
      v-if="!isMin(item)"
      class="pf-resize"
      title="拖动调整大小"
      @pointerdown.stop.prevent="onResizeStart($event, keyOf(item))"
      @pointermove="onResizeMove"
      @pointerup="onResizeEnd"
      @pointercancel="onResizeEnd"
    />
  </section>
</template>

<style scoped>
.pf-win {
  position: fixed;
  z-index: 65;
  display: flex;
  flex-direction: column;
  min-width: 240px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-2);
  overflow: hidden;
}
.pf-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 auto;
  padding: 8px 8px 8px 12px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--border);
  color: var(--text-2);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.pf-head:active { cursor: grabbing; }
.pf-win.min .pf-head { border-bottom: none; }
.pf-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}
.pf-acts { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.pf-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  display: grid;
  place-items: center;
  font-size: 11px;
  line-height: 1;
  color: var(--text-2);
  background: transparent;
  border-color: transparent;
  border-radius: 6px;
}
.pf-btn:hover { color: var(--text); background: var(--side-hover); border-color: transparent; }
.pf-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px;
  color: var(--text);
}
.pf-resize {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 16px;
  height: 16px;
  cursor: nwse-resize;
  touch-action: none;
}
.pf-resize::after {
  content: '';
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 7px;
  height: 7px;
  border-right: 2px solid var(--border-strong);
  border-bottom: 2px solid var(--border-strong);
  border-radius: 2px;
}
</style>
