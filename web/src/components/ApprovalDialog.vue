<script setup lang="ts">
/**
 * 本机能力审批框：由主进程通过 __tlHost.onApproval 推送，用户选择后回传。
 * 主进程是唯一裁决方，这里只负责展示与收集选择。
 */
import { computed } from 'vue'
import { useHostStore } from '../stores/host'

const host = useHostStore()
const isMode = computed(() => host.pending?.kind === 'mode')
</script>

<template>
  <Teleport to="body">
    <div v-if="host.pending" class="apv-mask" @click.self="host.reply('deny')">
      <div class="apv" role="dialog" aria-modal="true">
        <h3>{{ host.pending.title }}</h3>
        <pre class="apv-detail">{{ host.pending.detail }}</pre>
        <p class="apv-tip">
          {{
            isMode
              ? '该设置会持久保存，请只在你能接受风险时启用。'
              : '仅在你清楚该操作会影响什么时允许；拒绝不会中断当前任务的其他步骤。'
          }}
        </p>
        <div class="apv-foot">
          <button class="ghost" type="button" @click="host.reply('deny')">拒绝</button>
          <button v-if="!isMode" class="ghost" type="button" @click="host.reply('session')">
            本次运行始终允许
          </button>
          <button class="primary" type="button" @click="host.reply('once')">
            {{ isMode ? '确认启用' : '允许一次' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.apv-mask {
  position: fixed;
  inset: 0;
  z-index: 91;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
}
.apv {
  width: min(460px, calc(100vw - 40px));
  max-height: min(70vh, 560px);
  overflow: auto;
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
.apv h3 { margin: 0 0 10px; font-size: 15px; }
.apv-detail {
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  color: var(--text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.apv-tip { margin: 0 0 18px; color: var(--text-2); font-size: 12.5px; line-height: 1.6; }
.apv-foot { display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap; }
</style>
