<script setup lang="ts">
import { ref, watch } from 'vue'
import { api, type ToolInfo } from '../api/tianling'
import { useSettingsStore } from '../stores/settings'

const settings = useSettingsStore()

const FALLBACK: ToolInfo[] = [
  { name: 'skill_summarize', kind: 'skill', display: '摘要提炼', description: '对给定文本做结构化摘要，提炼关键结论与数据，适合长文压缩。' },
  { name: 'skill_translate', kind: 'skill', display: '翻译润色', description: '把文本翻译为目标语言，术语准确、语气自然。' },
  { name: 'skill_outline', kind: 'skill', display: '结构大纲', description: '为主题生成层次清晰的 Markdown 大纲，适合写报告或方案前规划。' },
  { name: 'skill_extract', kind: 'skill', display: '信息抽取', description: '从文本中抽取指定字段并输出 JSON，把资料转成结构化数据。' },
]

const skills = ref<ToolInfo[]>([])
const fileTools = ref<ToolInfo[]>([])

function load() {
  try {
    const all = api.tools()
    const skillList = all.filter((t) => t.kind === 'skill')
    skills.value = skillList.length ? skillList : FALLBACK
    fileTools.value = all.filter((t) => t.kind === 'file')
  } catch {
    skills.value = FALLBACK
    fileTools.value = []
  }
}

/** Lucide 风格线性图标：返回内联 SVG 字符串 */
function svg(paths: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
}

const ICONS: Record<string, string> = {
  // 摘要提炼：文档正文
  summarize:
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  // 翻译润色：语言
  translate:
    '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
  // 结构大纲：层级列表
  outline:
    '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  // 信息抽取：结构化括号
  extract:
    '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
  // 文案创作：羽毛笔
  copywriting:
    '<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5Z"/><line x1="16" x2="2" y1="8" y2="22"/><line x1="17.5" x2="9" y1="15" y2="15"/>',
  // 理财顾问：趋势线
  finance:
    '<path d="M22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  // 会议纪要：多人
  minutes:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  // 邮件撰写：信封
  email:
    '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  // 方案策划：灯泡
  proposal:
    '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  default:
    '<path d="M12 3v3"/><path d="M12 18v3"/><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z"/>',
}

function icon(name: string): string {
  const key = Object.keys(ICONS).find((k) => k !== 'default' && name.includes(k))
  return svg(key ? ICONS[key] : ICONS.default)
}

// 文件沙箱工具图标
const FILE_ICONS: Record<string, string> = {
  fs_write:
    '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4Z"/>',
  fs_read:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><circle cx="11.5" cy="14.5" r="2.5"/><path d="M13.3 16.3 15 18"/>',
  fs_list:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  fs_mkdir:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6"/><path d="M9 13h6"/>',
  fs_remove:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M9 13h6"/>',
  default:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
}

function fileIcon(name: string): string {
  return svg(FILE_ICONS[name] ?? FILE_ICONS.default)
}

// 内核异步加载：就绪后重新读取技能与文件工具，避免一直停留在回退清单
watch(
  () => settings.ready,
  () => load(),
  { immediate: true },
)
</script>

<template>
  <section class="page">
    <header class="head">
      <div>
        <h2 class="display">技能</h2>
        <p class="sub">智能体会在合适的任务中自动调用，过程会实时展示在编排活动流里。</p>
      </div>
      <span class="badge jade">{{ skills.length }} 项可用</span>
    </header>

    <div class="content">
      <div class="grid">
        <article v-for="s in skills" :key="s.name" class="card">
          <span class="ico" v-html="icon(s.name)" />
          <div class="body">
            <h3>{{ s.display }}</h3>
            <p>{{ s.description }}</p>
          </div>
        </article>
      </div>

      <template v-if="fileTools.length">
        <div class="section-head">
          <div>
            <h3 class="display">文件沙箱</h3>
            <p class="sub">智能体可在隔离的浏览器沙箱里创建目录、写文件、读文件，内容持久化在本地 IndexedDB。</p>
          </div>
          <span class="badge">{{ fileTools.length }} 个文件工具</span>
        </div>
        <div class="grid">
          <article v-for="t in fileTools" :key="t.name" class="card">
            <span class="ico file" v-html="fileIcon(t.name)" />
            <div class="body">
              <h3>{{ t.display }}</h3>
              <p>{{ t.description }}</p>
            </div>
          </article>
        </div>
      </template>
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
.sub { margin: 4px 0 0; color: var(--text-2); font-size: 12.5px; line-height: 1.6; }
.content { flex: 1; min-height: 0; overflow-y: auto; padding-bottom: 22px; }
.grid {
  padding: 20px clamp(20px, 4vw, 40px);
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 14px;
  align-content: start;
}
.section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px clamp(20px, 4vw, 40px) 0;
  border-top: 1px solid var(--border);
}
.section-head h3 { margin: 0; font-size: 15px; }
.section-head .sub { margin-top: 3px; }
.card {
  display: flex;
  gap: 12px;
  padding: 16px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow-1);
  transition: border-color 0.15s var(--ease-out), box-shadow 0.15s var(--ease-out);
}
.card:hover { border-color: var(--border-strong); box-shadow: var(--shadow-2); }
.ico {
  width: 40px;
  height: 40px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: linear-gradient(140deg, var(--seal-soft), color-mix(in srgb, var(--seal) 9%, var(--panel)));
  border: 1px solid color-mix(in srgb, var(--seal) 16%, transparent);
  color: var(--seal-text);
}
.ico :deep(svg) { width: 18px; height: 18px; display: block; }
.ico.file {
  background: linear-gradient(140deg, color-mix(in srgb, var(--info) 12%, var(--panel)), var(--panel-2));
  border-color: color-mix(in srgb, var(--info) 22%, transparent);
  color: var(--info);
}
.body { min-width: 0; }
.body h3 { margin: 2px 0 6px; font-size: 14px; color: var(--text); }
.body p { margin: 0; font-size: 12.5px; line-height: 1.65; color: var(--text-2); }
</style>
