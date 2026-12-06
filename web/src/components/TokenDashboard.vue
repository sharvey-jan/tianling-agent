<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useChatStore } from '../stores/chat'
import { computeUsageStats } from '../utils/stats'
import { fmtTokens } from '../utils/format'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()

/** 随会话数据实时汇总；关闭时组件不渲染，开销可忽略 */
const stats = computed(() => computeUsageStats(chat.sessions))

/** 近 14 天里单日最大用量，用于归一化柱高 */
const maxDay = computed(() => stats.value.byDay.reduce((mx, d) => Math.max(mx, d.tokens), 0))
function barHeight(tokens: number) {
  if (!maxDay.value) return '0%'
  // 有数据的柱给一个最小可见高度，避免 1 token 的柱完全消失
  return `${Math.max((tokens / maxDay.value) * 100, tokens > 0 ? 5 : 0)}%`
}

/** 排行横条宽度：以榜首会话为基准归一化 */
function rankWidth(tokens: number) {
  const top = stats.value.bySession[0]?.tokens
  if (!top) return '0%'
  return `${Math.max(Math.round((tokens / top) * 100), 4)}%`
}

const estPct = computed(() => Math.round(stats.value.estimatedRatio * 100))

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.open) emit('close')
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="mask" @click.self="emit('close')">
      <div class="modal" role="dialog" aria-modal="true" aria-label="用量统计">
        <header class="modal-head">
          <div class="head-text">
            <h3>用量统计</h3>
            <p class="sub">本机 Token 消耗汇总 · 按日与按会话</p>
          </div>
          <button class="ghost close" type="button" @click="emit('close')">✕</button>
        </header>

        <div class="modal-body">
          <!-- 空态：没有任何 usage 数据 -->
          <div v-if="!stats.total" class="empty">
            <svg class="empty-ico" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 20v-6" class="ico-stroke" />
              <path d="M12 20V6" class="ico-stroke" />
              <path d="M19 20v-9" class="ico-stroke" />
            </svg>
            <p class="empty-title">暂无用量数据</p>
            <p class="empty-hint">开始对话后，这里会展示 Token 的每日消耗与会话排行。</p>
          </div>

          <template v-else>
            <!-- 总览 -->
            <section class="overview">
              <div class="ov-main" title="所有会话累计消耗（含 14 天之前）">
                <span class="ov-total">{{ fmtTokens(stats.total) || '0' }}</span>
                <span class="ov-unit">tokens</span>
              </div>
              <div class="ov-side">
                <span class="badge">{{ stats.msgCount }} 条消息</span>
                <span
                  v-if="estPct > 0"
                  class="badge warn"
                  title="流式响应拿不到模型返回的真实用量时，按字符数估算"
                >约 {{ estPct }}% 为估算</span>
              </div>
            </section>

            <!-- 近 14 天柱状图 -->
            <section class="block">
              <h4>近 14 天用量</h4>
              <div class="chart">
                <div
                  v-for="d in stats.byDay"
                  :key="d.date"
                  class="col"
                  :title="`${d.date} · ${d.tokens} tokens`"
                >
                  <div class="track">
                    <div class="fill" :style="{ height: barHeight(d.tokens) }"></div>
                  </div>
                  <span class="date">{{ d.date }}</span>
                </div>
              </div>
            </section>

            <!-- 会话排行 -->
            <section v-if="stats.bySession.length" class="block">
              <h4>会话排行 <span class="hint">消耗最多的前 {{ stats.bySession.length }} 个会话</span></h4>
              <div v-for="s in stats.bySession" :key="s.id" class="rank">
                <div class="rank-head">
                  <span class="rank-title">{{ s.title }}</span>
                  <span class="rank-meta">{{ fmtTokens(s.tokens) || '0' }} · {{ s.msgCount }} 条</span>
                </div>
                <div class="rank-track">
                  <div class="rank-fill" :style="{ width: rankWidth(s.tokens) }"></div>
                </div>
              </div>
            </section>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 层级：设置 80 < 用量统计 82 < 命令面板 88 < ConfirmDialog 90 < Toast 99 */
.mask {
  position: fixed;
  inset: 0;
  z-index: 82;
  background: var(--modal-mask);
  display: grid;
  place-items: center;
  animation: fade-in 0.15s var(--ease-out);
}
@keyframes fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
.modal {
  width: min(600px, calc(100vw - 40px));
  max-height: min(660px, calc(100vh - 60px));
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: var(--shadow-2);
  overflow: hidden;
  animation: pop-in 0.18s var(--ease-out);
}
@keyframes pop-in {
  from { opacity: 0; transform: translateY(6px) scale(0.99); }
  to { opacity: 1; transform: none; }
}
.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px 12px;
  border-bottom: 1px solid var(--border);
}
.head-text h3 { margin: 0; font-size: 16px; }
.sub { margin: 3px 0 0; color: var(--text-2); font-size: 12px; }
.close { padding: 4px 10px; }

.modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

/* 总览 */
.overview {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 14px 18px;
  background: var(--panel-2);
  border-radius: 12px;
}
.ov-main { display: flex; align-items: baseline; gap: 8px; }
.ov-total { font-size: 32px; font-weight: 700; line-height: 1.1; color: var(--text); letter-spacing: -0.01em; }
.ov-unit { font-size: 12px; color: var(--text-2); letter-spacing: 0.06em; }
.ov-side { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

.block h4 { margin: 0 0 10px; font-size: 13px; color: var(--text); }
.block .hint { margin-left: 6px; font-size: 11px; font-weight: 400; color: var(--text-2); }

/* 柱状图：14 根柱，最大值归一化高度 */
.chart { display: flex; gap: 5px; align-items: flex-end; }
.col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  cursor: default;
}
.track {
  width: 100%;
  height: 110px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: var(--panel-2);
  border-radius: 7px;
  overflow: hidden;
}
.fill {
  width: 55%;
  max-width: 30px;
  min-height: 0;
  background: var(--seal);
  opacity: 0.82;
  border-radius: 4px 4px 2px 2px;
  transition: height 0.25s var(--ease-out);
}
.date {
  font-size: 9.5px;
  line-height: 1;
  color: var(--text-2);
  white-space: nowrap;
}

/* 会话排行：横条 + token 数 + 消息数 */
.rank { margin-bottom: 12px; }
.rank:last-child { margin-bottom: 0; }
.rank-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 5px;
  font-size: 12.5px;
}
.rank-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}
.rank-meta { flex: 0 0 auto; color: var(--text-2); font-size: 11.5px; }
.rank-track {
  height: 8px;
  background: var(--panel-2);
  border-radius: 999px;
  overflow: hidden;
}
.rank-fill {
  height: 100%;
  background: var(--seal);
  opacity: 0.75;
  border-radius: 999px;
  transition: width 0.25s var(--ease-out);
}

/* 空态 */
.empty { text-align: center; padding: 46px 0 42px; }
.empty-ico { width: 38px; height: 38px; color: var(--text-2); opacity: 0.6; }
.ico-stroke {
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
.empty-title { margin: 14px 0 4px; font-size: 14px; color: var(--text); }
.empty-hint { margin: 0; font-size: 12.5px; color: var(--text-2); }

/* 窄屏（≤820px）：统一宽度 min(92vw, 原宽)，压缩内边距 */
@media (max-width: 820px) {
  .modal { width: min(92vw, 600px); max-height: min(660px, calc(100vh - 40px)); }
  .modal-head { padding: 14px 16px 10px; }
  .modal-body { padding: 14px 16px 18px; }
  .overview { padding: 12px 14px; }
  .ov-total { font-size: 26px; }
  .chart { gap: 3px; }
  .track { height: 90px; }
  .date { font-size: 8.5px; }
}
</style>
