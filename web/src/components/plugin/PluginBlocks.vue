<script setup lang="ts">
/**
 * 声明式块渲染：把 manifest 的 blocks 渲染成表单/按钮等原生元素，不执行插件脚本。
 * 约定：input 块的值通过 provide/inject 在递归 row 子组件间共享同一份 values；按钮点击前用
 * renderTemplate 把 `{{input:<id>}}` 替换为当前输入值，再交给 executePluginAction。
 * 与 PluginHost 的关系：blocks 型 UI 由本组件承载，html 型 UI 走 PluginFrame。
 */
import { inject, provide, reactive, watch } from 'vue'
import { executePluginAction } from '../../plugins/actions'
import { renderTemplate } from '../../plugins/template'
import type { PluginAction, PluginBlock } from '../../plugins/types'

defineOptions({ name: 'PluginBlocks' })

const props = defineProps<{ blocks: PluginBlock[]; pluginId: string }>()

// row 递归会创建子组件实例：通过 provide/inject 共享同一份输入值，
// 保证嵌套在 row 里的按钮也能读取同层/外层 input 的值。
const VALUES_KEY = 'tianling-plugin-values'
const injected = inject<Record<string, string> | null>(VALUES_KEY, null)
const values = injected ?? reactive<Record<string, string>>({})
provide(VALUES_KEY, values)

function seed(blocks: PluginBlock[]) {
  for (const b of blocks) {
    if (b.type === 'input' && values[b.id] === undefined) values[b.id] = b.value ?? ''
    else if (b.type === 'row') seed(b.blocks)
  }
}

watch(() => props.blocks, seed, { immediate: true, deep: true })

/** 把 `{{input:<id>}}` 占位替换为同层输入框当前值。 */
function resolveAction(action: PluginAction): PluginAction {
  const copy = JSON.parse(JSON.stringify(action)) as PluginAction
  const r = (s: string) => renderTemplate(s, values)
  switch (copy.type) {
    case 'insertText':
      copy.text = r(copy.text)
      break
    case 'notify':
      copy.message = r(copy.message)
      break
    case 'kbSearch':
      copy.query = r(copy.query)
      break
    case 'kbIngest':
      copy.title = r(copy.title)
      copy.text = r(copy.text)
      break
    default:
      break
  }
  return copy
}

async function onButton(action: PluginAction) {
  await executePluginAction(props.pluginId, resolveAction(action))
}
</script>

<template>
  <div class="pb-blocks">
    <template v-for="(b, i) in blocks" :key="i">
      <component :is="'h' + (b.level ?? 2)" v-if="b.type === 'heading'" class="pb-heading">{{ b.text }}</component>

      <p v-else-if="b.type === 'text'" class="pb-text">{{ b.text }}</p>

      <ol v-else-if="b.type === 'list' && b.ordered" class="pb-list">
        <li v-for="(item, j) in b.items" :key="j">{{ item }}</li>
      </ol>
      <ul v-else-if="b.type === 'list'" class="pb-list">
        <li v-for="(item, j) in b.items" :key="j">{{ item }}</li>
      </ul>

      <table v-else-if="b.type === 'table'" class="pb-table">
        <thead>
          <tr>
            <th v-for="(h, j) in b.head" :key="j">{{ h }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, j) in b.rows" :key="j">
            <td v-for="(cell, k) in row" :key="k">{{ cell }}</td>
          </tr>
        </tbody>
      </table>

      <pre v-else-if="b.type === 'code'" class="pb-code" :data-lang="b.lang || ''"><code>{{ b.text }}</code></pre>

      <hr v-else-if="b.type === 'divider'" class="pb-divider" />

      <div v-else-if="b.type === 'input'" class="pb-field">
        <label v-if="b.label">{{ b.label }}</label>
        <textarea v-if="b.multiline" v-model="values[b.id]" rows="3" :placeholder="b.placeholder" />
        <input v-else v-model="values[b.id]" :placeholder="b.placeholder" />
      </div>

      <div v-else-if="b.type === 'button'" class="pb-actions">
        <button :class="[b.variant === 'ghost' ? 'ghost' : 'primary', 'pb-btn']" @click="onButton(b.action)">
          {{ b.label }}
        </button>
      </div>

      <div v-else-if="b.type === 'row'" class="pb-row">
        <PluginBlocks :blocks="b.blocks" :plugin-id="pluginId" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.pb-blocks {
  display: flex;
  flex-direction: column;
  gap: 10px;
  color: var(--text);
  font-size: 13px;
  line-height: 1.65;
}

.pb-heading {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.pb-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.pb-list {
  margin: 0;
  padding-left: 20px;
}

.pb-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.pb-table th,
.pb-table td {
  border: 1px solid var(--border);
  padding: 5px 8px;
  text-align: left;
  vertical-align: top;
}

.pb-table th {
  background: var(--panel-2);
  font-weight: 600;
}

.pb-code {
  margin: 0;
  padding: 10px 12px;
  overflow: auto;
  background: var(--panel-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  white-space: pre-wrap;
  word-break: break-word;
}

.pb-divider {
  margin: 2px 0;
  border: 0;
  border-top: 1px solid var(--border);
}

.pb-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pb-field label {
  font-size: 12px;
  color: var(--text-2);
}

.pb-field input,
.pb-field textarea {
  width: 100%;
}

.pb-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pb-actions {
  display: flex;
  gap: 8px;
}

.pb-btn {
  font-size: 12.5px;
  padding: 6px 14px;
}
</style>
