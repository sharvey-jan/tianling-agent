import { defineStore } from 'pinia'
import { reactive } from 'vue'

export interface PlanStepDraft {
  title: string
  detail: string
  /** 依赖的前置步骤下标（只读展示，不支持在弹窗内编辑） */
  deps?: number[]
}

interface PlanReviewState {
  open: boolean
  goal: string
  steps: PlanStepDraft[]
}

let resolver: ((payload: string | null) => void) | null = null

/** 计划确认：以 Promise 形式把用户修改后的计划回传给 Go 内核。 */
export const usePlanReviewStore = defineStore('planReview', {
  state: () =>
    reactive<PlanReviewState>({
      open: false,
      goal: '',
      steps: [],
    }),
  actions: {
    /** Go 侧传入计划 JSON，返回修改后的计划 JSON；取消时返回 null。 */
    ask(raw: string): Promise<string | null> {
      let plan: { goal?: string; steps?: PlanStepDraft[] } = {}
      try {
        plan = JSON.parse(raw)
      } catch {
        plan = {}
      }
      // 已有待确认计划时，直接取消旧请求，避免堆叠
      if (this.open && resolver) {
        const prev = resolver
        resolver = null
        prev(null)
      }
      this.goal = plan.goal || ''
      this.steps = (plan.steps || []).map((s) => ({ title: s.title || '', detail: s.detail || '', deps: s.deps }))
      this.open = true
      return new Promise<string | null>((resolve) => {
        resolver = resolve
      })
    },
    addStep() {
      this.steps.push({ title: '', detail: '' })
    },
    removeStep(i: number) {
      this.steps.splice(i, 1)
    },
    moveStep(i: number, delta: number) {
      const j = i + delta
      if (j < 0 || j >= this.steps.length) return
      const [item] = this.steps.splice(i, 1)
      this.steps.splice(j, 0, item)
    },
    confirm() {
      const steps = this.steps
        .map((s) => ({ title: s.title.trim(), detail: s.detail.trim(), deps: s.deps }))
        .filter((s) => s.title)
      if (!steps.length) return
      this.open = false
      const r = resolver
      resolver = null
      r?.(JSON.stringify({ goal: this.goal, steps }))
    },
    cancel() {
      this.open = false
      const r = resolver
      resolver = null
      r?.(null)
    },
  },
})
