<script setup lang="ts">
defineProps<{
  open: boolean
  message: string
  title?: string
  confirmText?: string
}>()

const emit = defineEmits<{ confirm: []; cancel: [] }>()
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="confirm-mask" @click.self="emit('cancel')">
      <div class="confirm" role="dialog" aria-modal="true">
        <h3>{{ title || '确认操作' }}</h3>
        <p>{{ message }}</p>
        <div class="confirm-foot">
          <button class="ghost" @click="emit('cancel')">取消</button>
          <button class="danger" @click="emit('confirm')">{{ confirmText || '删除' }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.confirm-mask {
  position: fixed;
  inset: 0;
  /* 高于设置/编排等弹窗（80-86），低于 Toast（99）：确认框必须始终置顶可点 */
  z-index: 90;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
}
.confirm {
  width: min(380px, calc(100vw - 40px));
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  padding: 20px 22px 16px;
  animation: pop-in 0.14s var(--ease-out);
}
@keyframes pop-in {
  from { transform: scale(0.96); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
}
.confirm h3 { margin: 0 0 8px; font-size: 15px; }
.confirm p { margin: 0 0 18px; color: var(--text-2); font-size: 13px; line-height: 1.6; }
.confirm-foot { display: flex; justify-content: flex-end; gap: 10px; }
.danger { color: var(--seal-text); border-color: var(--seal); }
.danger:hover { background: var(--seal-soft); }

/* 窄屏（≤820px）：统一宽度 min(92vw, 原宽)，按钮触控化 */
@media (max-width: 820px) {
  .confirm { width: min(92vw, 380px); padding: 18px 18px 14px; }
  .confirm-foot button { min-height: 40px; }
}
</style>
