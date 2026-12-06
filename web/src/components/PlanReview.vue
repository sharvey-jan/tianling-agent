<script setup lang="ts">
import { usePlanReviewStore } from '../stores/planReview'

const review = usePlanReviewStore()
</script>

<template>
  <Teleport to="body">
    <div v-if="review.open" class="pr-mask" @click.self="review.cancel()">
      <div class="pr" role="dialog" aria-modal="true" aria-label="确认执行计划">
        <header class="pr-head">
          <div>
            <h3>确认执行计划</h3>
            <p class="pr-goal" :title="review.goal">{{ review.goal }}</p>
          </div>
          <button class="ghost" type="button" @click="review.cancel()">✕</button>
        </header>

        <div class="pr-body">
          <div class="pr-tip">可修改步骤标题与说明、调整顺序或删除；确认后按此计划执行。</div>
          <div v-for="(s, i) in review.steps" :key="i" class="pr-step">
            <div class="pr-idx">{{ i + 1 }}</div>
            <div class="pr-fields">
              <input v-model="s.title" class="pr-title" placeholder="步骤标题" />
              <textarea v-model="s.detail" class="pr-detail" rows="2" placeholder="该步骤要做什么、产出什么" />
              <div v-if="s.deps?.length" class="pr-deps">依赖步骤 {{ s.deps.map((d) => d + 1).join('、') }}</div>
            </div>
            <div class="pr-ops">
              <button type="button" class="ghost mini" :disabled="i === 0" title="上移" @click="review.moveStep(i, -1)">↑</button>
              <button type="button" class="ghost mini" :disabled="i === review.steps.length - 1" title="下移" @click="review.moveStep(i, 1)">↓</button>
              <button type="button" class="ghost mini danger" title="删除" @click="review.removeStep(i)">✕</button>
            </div>
          </div>
          <button type="button" class="ghost add" @click="review.addStep()">＋ 添加步骤</button>
        </div>

        <footer class="pr-foot">
          <button type="button" @click="review.cancel()">取消执行</button>
          <button type="button" class="primary" :disabled="!review.steps.some((s) => s.title.trim())" @click="review.confirm()">
            确认并开始
          </button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.pr-mask {
  position: fixed;
  inset: 0;
  z-index: 84;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
}
.pr {
  width: min(680px, calc(100vw - 40px));
  height: min(620px, calc(100vh - 60px));
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  overflow: hidden;
}
.pr-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px 10px;
  border-bottom: 1px solid var(--border);
}
.pr-head h3 { margin: 0; font-size: 15px; }
.pr-goal {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 520px;
}
.pr-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 18px 16px; }
.pr-tip { font-size: 12px; color: var(--text-2); margin-bottom: 10px; }
.pr-step { display: flex; gap: 10px; padding: 10px 0; border-top: 1px solid var(--border); }
.pr-step:first-of-type { border-top: none; }
.pr-idx {
  flex: 0 0 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--seal-soft);
  color: var(--seal-text);
  font-size: 11px;
  font-weight: 600;
  margin-top: 4px;
}
.pr-fields { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.pr-title { font-size: 13px; font-weight: 600; }
.pr-detail { resize: vertical; min-height: 44px; font-size: 12.5px; }
.pr-deps { font-size: 11px; color: var(--text-2); }
.pr-ops { display: flex; flex-direction: column; gap: 4px; flex: 0 0 auto; }
.mini { width: 24px; height: 22px; padding: 0; font-size: 11px; line-height: 1; }
.mini.danger { color: var(--seal-text); }
.mini:disabled { opacity: 0.35; }
.add { align-self: flex-start; margin-top: 10px; font-size: 12.5px; }
.pr-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 18px;
  border-top: 1px solid var(--border);
}

/* 窄屏（≤820px）：统一宽度 min(92vw, 原宽)，步骤操作按钮触控化 */
@media (max-width: 820px) {
  .pr { width: min(92vw, 680px); }
  .pr-head { padding: 12px 14px 8px; }
  .pr-body { padding: 10px 14px 14px; }
  .pr-foot { padding: 10px 14px; }
  .pr-foot button { min-height: 40px; }
  .mini { width: 32px; height: 32px; font-size: 12px; }
}
</style>
