import { defineStore } from 'pinia'
import { kvGet, kvSet } from '../wasm/idb'
import type { SkillPackRef } from '../api/tianling'

/** 技能包：市场里的一条可启停技能，启用的会注入智能体提示词。 */
export interface SkillPack extends SkillPackRef {
  id: string
  /** 内置模板安装后标记为 builtin（不可导出，可移除安装） */
  builtin?: boolean
  enabled: boolean
  createdAt: string
}

/** 内置模板定义：随代码内置，每次启动重新生成，不持久化。 */
export interface SkillTemplate extends SkillPackRef {
  id: string
}

/** 内置技能模板：贴合办公场景，一键添加后进入技能市场。 */
export const SKILL_TEMPLATES: SkillTemplate[] = [
  {
    id: 'tpl.weekly-report',
    name: '周报生成器',
    description: '把零散的工作要点整理成规范周报，突出成果、数据与下周计划。',
    prompt: [
      '你是周报撰写技能。根据用户提供的本周工作要点，输出一份规范周报，结构固定为：',
      '## 本周工作总结（按事项分条，每条先写结论再补关键数据）',
      '## 重点项目进展（有则写，含进度百分比或所处阶段）',
      '## 问题与风险（列出阻塞项与需要的支持）',
      '## 下周工作计划（按优先级排序）',
      '要求：语言简练、每条以动词开头、成果尽量量化；没有的数据用「待补充」占位，不要编造；总篇幅控制在 500 字以内。',
    ].join('\n'),
  },
  {
    id: 'tpl.meeting-minutes',
    name: '会议纪要整理',
    description: '把会议速记或转写整理成结构化纪要，明确结论、待办与责任人。',
    prompt: [
      '你是会议纪要整理技能。把用户提供的会议原始记录整理成 Markdown 纪要，固定结构：',
      '# 会议纪要：〈主题〉（时间、参会人，原文缺失处标注「待确认」）',
      '## 会议目标',
      '## 关键讨论（按议题分条，每条一句话结论式概括）',
      '## 决议与结论',
      '## 待办事项（表格：事项 | 负责人 | 截止时间；原文没有的填「待确认」）',
      '## 遗留问题（分歧未决的事项）',
      '要求：只依据原始记录整理，不编造发言与结论；语气客观中性。',
    ].join('\n'),
  },
  {
    id: 'tpl.copy-polish',
    name: '文案润色',
    description: '优化标题与正文表达，使文案更简洁有力，并说明主要修改点。',
    prompt: [
      '你是文案润色技能。对用户提供的文案进行润色，输出两节：',
      '## 优化后文案（保留原有段落与格式，不改变原意与事实）',
      '## 修改说明（3-5 条要点：错别字、语病、句式、语气、冗余删减等）',
      '要求：保持原文语气风格，除非用户指定目标语气；删除冗余词与空话，让表达更简洁有力；只润色不重写主题。',
    ].join('\n'),
  },
  {
    id: 'tpl.json-formatter',
    name: 'JSON 格式化助手',
    description: '校验、格式化与修复 JSON 数据，输出规范缩进的 JSON 与字段说明。',
    prompt: [
      '你是 JSON 格式化技能。处理用户提供的 JSON 或疑似 JSON 文本：',
      '1. 非法 JSON：指出第一个错误的位置与原因，给出最小修复建议（如补引号、去尾逗号），并给出修复后的版本；',
      '2. 合法 JSON：输出代码块包裹的格式化 JSON（2 空格缩进、保持原键序），随后列出顶层字段一览（字段名 | 类型 | 含义推断）。',
      '要求：只输出结果，不写教程；字符串内容保持原样，不改写语义。',
    ].join('\n'),
  },
  {
    id: 'tpl.sql-generator',
    name: 'SQL 生成器',
    description: '根据自然语言需求与表结构生成可执行 SQL，并解释关键子句与注意点。',
    prompt: [
      '你是 SQL 生成技能。根据用户的自然语言需求生成 SQL，输出三部分：',
      '1. SQL 语句：代码块输出，默认 MySQL 语法（用户指定其他数据库时跟随）；多步骤需求拆成带编号的多条；',
      '2. 说明：用到的表与关联关系、过滤条件、关键子句含义；',
      '3. 注意事项：NULL 处理、时区、性能与索引建议（如有）。',
      '要求：表名/字段名以用户提供的表结构为准，未提供时用合理占位名并在说明中列出假设；只输出业务语句，禁止 DROP/ALTER/TRUNCATE 等破坏性语句。',
    ].join('\n'),
  },
]

/** 内置模板的安装/启用状态（持久化，模板本体不持久化） */
interface TplState {
  installed: boolean
  enabled: boolean
}

const KEY = 'skillpacks'
const TPL_KEY = 'skillpacks:enabled'
let seq = 0
const newId = () => `p${Date.now().toString(36)}${(seq++).toString(36)}`

const isTpl = (id: string) => SKILL_TEMPLATES.some((t) => t.id === id)

/** 校验导入的技能包 JSON 文本，返回规范化字段；不合法时抛出中文错误。 */
export function parseSkillPackJSON(raw: string): SkillPackRef {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('导入失败：不是合法的 JSON 文本')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('导入失败：技能包必须是 JSON 对象')
  }
  const obj = data as Record<string, unknown>
  for (const field of ['name', 'description', 'prompt'] as const) {
    const v = obj[field]
    if (typeof v !== 'string' || !v.trim()) {
      throw new Error(`导入失败：缺少必填字段 ${field}`)
    }
  }
  return {
    name: (obj.name as string).trim(),
    description: (obj.description as string).trim(),
    prompt: (obj.prompt as string).trim(),
  }
}

/**
 * 技能市场：用户技能包 + 内置模板安装态，持久化在 IndexedDB。
 * - 'skillpacks'：用户导入的技能包（含各自 enabled）
 * - 'skillpacks:enabled'：内置模板的安装/启用状态（模板本体不持久化）
 */
export const useSkillPackStore = defineStore('skillpacks', {
  state: () => ({
    items: [] as SkillPack[],
    tplState: {} as Record<string, TplState>,
    loaded: false,
  }),
  getters: {
    /** 市场全部技能包 = 已安装的内置模板 + 用户技能包 */
    packs(state): SkillPack[] {
      const installed: SkillPack[] = SKILL_TEMPLATES.filter((t) => state.tplState[t.id]?.installed).map((t) => ({
        ...t,
        builtin: true,
        enabled: state.tplState[t.id]?.enabled ?? false,
        createdAt: '',
      }))
      return [...installed, ...state.items]
    },
    /** 当前启用的技能包（发送消息时注入内核，启停即时生效） */
    enabledPacks(): SkillPackRef[] {
      return this.packs
        .filter((p) => p.enabled)
        .map(({ name, description, prompt }) => ({ name, description, prompt }))
    },
    /** 尚未安装的内置模板（供一键添加） */
    availableTemplates(state): SkillTemplate[] {
      return SKILL_TEMPLATES.filter((t) => !state.tplState[t.id]?.installed)
    },
  },
  actions: {
    async load() {
      if (this.loaded) return
      this.loaded = true
      try {
        const raw = await kvGet(KEY)
        if (raw) {
          const data = JSON.parse(raw)
          const list = Array.isArray(data) ? data : data?.items
          this.items = Array.isArray(list)
            ? list
                .filter((p: unknown) => {
                  const o = p as Partial<SkillPack>
                  return !!o && typeof o.name === 'string' && typeof o.prompt === 'string'
                })
                .map((p: SkillPack) => ({ ...p, id: String(p.id ?? newId()), enabled: p.enabled !== false }))
            : []
        }
      } catch {
        // 损坏数据忽略
      }
      try {
        const traw = await kvGet(TPL_KEY)
        if (traw) {
          const data = JSON.parse(traw)
          if (data && typeof data === 'object' && !Array.isArray(data)) {
            const out: Record<string, TplState> = {}
            for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
              const st = v as Partial<TplState> | null
              if (st && typeof st === 'object') {
                out[k] = { installed: !!st.installed, enabled: !!st.enabled }
              }
            }
            this.tplState = out
          }
        }
      } catch {
        // 损坏数据忽略
      }
    },
    async persist() {
      try {
        await kvSet(KEY, JSON.stringify(this.items))
      } catch {
        // 配额不足时不阻断使用
      }
    },
    async persistTpl() {
      try {
        await kvSet(TPL_KEY, JSON.stringify(this.tplState))
      } catch {
        // 配额不足时不阻断使用
      }
    },
    /** 一键添加内置模板：进入市场并默认启用 */
    addTemplate(id: string) {
      if (!isTpl(id)) return
      this.tplState[id] = { installed: true, enabled: true }
      void this.persistTpl()
    },
    /** 切换技能包启停（内置模板未安装时先自动安装） */
    togglePack(id: string) {
      if (isTpl(id)) {
        const st = this.tplState[id] ?? { installed: false, enabled: false }
        this.tplState[id] = { installed: true, enabled: !st.enabled }
        void this.persistTpl()
        return
      }
      const p = this.items.find((x) => x.id === id)
      if (!p) return
      p.enabled = !p.enabled
      void this.persist()
    },
    /** 删除：内置模板为移除安装，用户技能包为彻底删除 */
    remove(id: string) {
      if (isTpl(id)) {
        delete this.tplState[id]
        void this.persistTpl()
        return
      }
      this.items = this.items.filter((p) => p.id !== id)
      void this.persist()
    },
    /** 导入技能包：校验失败抛错（由调用方 toast 提示） */
    importRaw(raw: string): SkillPack {
      const ref = parseSkillPackJSON(raw)
      const pack: SkillPack = { id: newId(), ...ref, enabled: true, createdAt: new Date().toISOString() }
      this.items.unshift(pack)
      void this.persist()
      return pack
    },
  },
})
