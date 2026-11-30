<script setup lang="ts">
import { useToastStore } from '../stores/toast'

const toast = useToastStore()
</script>

<template>
  <div class="toasts" aria-live="polite">
    <div v-for="t in toast.toasts" :key="t.id" class="toast" :class="t.kind" @click="toast.dismiss(t.id)">
      {{ t.text }}
    </div>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed; top: 16px; right: 16px; z-index: 99;
  display: flex; flex-direction: column; gap: 8px;
  max-width: min(380px, calc(100vw - 32px));
}
.toast {
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--toast-bg);
  color: var(--toast-fg);
  font-size: 13px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
  cursor: pointer;
  animation: slide-in 0.18s ease;
  border-left: 3px solid var(--jade);
}
.toast.error { border-left-color: var(--seal); }
.toast.info { border-left-color: var(--info); }
@keyframes slide-in {
  from { transform: translateX(14px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
</style>
