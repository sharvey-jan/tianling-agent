// DAG 调度：当计划步骤声明了依赖时，按拓扑分批并发执行。
// 关键约束：全无依赖的计划保持旧版按声明顺序串行语义；依赖成环时上报错误并降级为
// 按声明顺序执行，避免死锁；某步骤失败会标记其后继步骤跳过，无关分支继续执行。
package agentcore

import (
	"fmt"
	"sort"
	"sync"
)

// planHasDeps 报告计划中是否存在任何显式依赖。
// 全无 deps 时保持旧版「按声明顺序串行执行」的语义。
func planHasDeps(steps []PlanStep) bool {
	for _, s := range steps {
		if len(s.Deps) > 0 {
			return true
		}
	}
	return false
}

// normalizeDeps 清理依赖下标：越界、自依赖与重复项会被丢弃。
// 用户可能在计划确认环节增删/移动步骤，导致依赖下标失效，这里做一次兜底。
func normalizeDeps(steps []PlanStep) {
	n := len(steps)
	for i := range steps {
		if len(steps[i].Deps) == 0 {
			continue
		}
		seen := make(map[int]bool, len(steps[i].Deps))
		kept := make([]int, 0, len(steps[i].Deps))
		for _, d := range steps[i].Deps {
			if d < 0 || d >= n || d == i || seen[d] {
				continue
			}
			seen[d] = true
			kept = append(kept, d)
		}
		steps[i].Deps = kept
	}
}

// sortedDeps 返回步骤 i 的依赖下标（升序去重，且已剔除非法值）。
func sortedDeps(steps []PlanStep, i int) []int {
	if i < 0 || i >= len(steps) || len(steps[i].Deps) == 0 {
		return nil
	}
	seen := make(map[int]bool, len(steps[i].Deps))
	out := make([]int, 0, len(steps[i].Deps))
	for _, d := range steps[i].Deps {
		if d < 0 || d >= len(steps) || d == i || seen[d] {
			continue
		}
		seen[d] = true
		out = append(out, d)
	}
	sort.Ints(out)
	return out
}

// depsOutputs 取出步骤 i 各依赖步骤的产出（与 sortedDeps 顺序对齐）。
func depsOutputs(steps []PlanStep, outputs []string, i int) []string {
	deps := sortedDeps(steps, i)
	if len(deps) == 0 {
		return nil
	}
	out := make([]string, 0, len(deps))
	for _, d := range deps {
		if d < len(outputs) {
			out = append(out, outputs[d])
		}
	}
	return out
}

// failedDep 返回第一个已失败的前置步骤下标，没有则返回 -1。
func failedDep(deps []int, failed []bool) int {
	for _, d := range deps {
		if d >= 0 && d < len(failed) && failed[d] {
			return d
		}
	}
	return -1
}

// topoWaves 按依赖关系把步骤划分为可并行执行的批次（wave）：
// 每个 wave 内的步骤互不依赖，且其全部依赖都已在之前的 wave 完成。
// deps 为 0-based 步骤下标，无 deps 的步骤彼此独立、可同批执行。
// 依赖越界/自依赖会被忽略；存在环时返回 error。
func topoWaves(steps []PlanStep) ([][]int, error) {
	n := len(steps)
	indeg := make([]int, n)
	dependents := make([][]int, n)
	for i := range steps {
		for _, d := range sortedDeps(steps, i) {
			indeg[i]++
			dependents[d] = append(dependents[d], i)
		}
	}
	done := make([]bool, n)
	waves := make([][]int, 0, n)
	remaining := n
	for remaining > 0 {
		wave := make([]int, 0, n)
		for i := 0; i < n; i++ {
			if !done[i] && indeg[i] == 0 {
				wave = append(wave, i)
			}
		}
		if len(wave) == 0 {
			return nil, fmt.Errorf("计划依赖存在环，无法确定执行顺序")
		}
		for _, i := range wave {
			done[i] = true
			remaining--
			for _, j := range dependents[i] {
				indeg[j]--
			}
		}
		waves = append(waves, wave)
	}
	return waves, nil
}

// runDAG 按拓扑批次执行步骤：每轮把「依赖已全部完成」的步骤最多 maxWorkers 个并发执行，
// 直到全部完成。依赖失败的后继步骤会被标记失败并跳过，无关步骤继续执行。
// 依赖成环时追加一条 error 活动，并降级为按声明顺序串行执行，避免编排死锁。
func (o *Orchestrator) runDAG(task string, plan *planJSON, outputs []string, histCtx string, onEvent func(evType, payload string)) error {
	waves, err := topoWaves(plan.Steps)
	if err != nil {
		emitActivity(onEvent, Activity{
			ID:     "dag",
			Kind:   "error",
			Title:  "计划依赖存在环，已降级为按顺序执行",
			Detail: err.Error(),
			Status: "failed",
		})
		return o.runSequentialDAG(task, plan, outputs, histCtx, onEvent)
	}

	failed := make([]bool, len(plan.Steps))
	completed := 0
	for _, wave := range waves {
		if o.client.Stopped() {
			return ErrStopped
		}
		// 安全暂停点：每批步骤启动前检查一次（步骤内部还有工具轮次边界暂停点）
		if o.pauseGate(onEvent, pausedInfo{
			StepIndex: wave[0],
			StepTitle: plan.Steps[wave[0]].Title,
			Completed: completed,
			Total:     len(plan.Steps),
			Message:   fmt.Sprintf("已暂停（已完成 %d/%d 步，本批 %d 个步骤尚未开始）", completed, len(plan.Steps), len(wave)),
		}) {
			return ErrStopped
		}
		// 单批最多 maxWorkers 个并发，避免计划失控
		for start := 0; start < len(wave); start += maxWorkers {
			end := start + maxWorkers
			if end > len(wave) {
				end = len(wave)
			}
			chunk := wave[start:end]

			// 先淘汰「前置步骤已失败」的步骤，其余按批并发执行
			runnable := make([]int, 0, len(chunk))
			for _, i := range chunk {
				if d := failedDep(sortedDeps(plan.Steps, i), failed); d >= 0 {
					failed[i] = true
					emit(onEvent, EvError, map[string]interface{}{
						"index":   i,
						"message": fmt.Sprintf("步骤%d跳过：前置步骤 %d 失败", i+1, d+1),
					})
					continue
				}
				runnable = append(runnable, i)
			}
			if len(runnable) == 0 {
				continue
			}

			var wg sync.WaitGroup
			var mu sync.Mutex
			stopped := false
			for _, i := range runnable {
				i := i
				emitThinking(onEvent, fmt.Sprintf("正在处理第 %d/%d 步 · %s", i+1, len(plan.Steps), plan.Steps[i].Title))
				emit(onEvent, EvStepStart, map[string]int{"index": i})
				wg.Add(1)
				go func() {
					defer wg.Done()
					out, werr := o.runWorker(task, plan, i, depsOutputs(plan.Steps, outputs, i), "", histCtx, onEvent)
					if werr != nil {
						if o.client.Stopped() {
							mu.Lock()
							stopped = true
							mu.Unlock()
							return
						}
						mu.Lock()
						failed[i] = true
						mu.Unlock()
						emit(onEvent, EvError, map[string]interface{}{
							"index":   i,
							"message": fmt.Sprintf("步骤%d执行失败: %v", i+1, werr),
						})
						return
					}
					outputs[i] = out
					emit(onEvent, EvStepDone, map[string]interface{}{"index": i, "output": out})
				}()
			}
			wg.Wait()
			if stopped {
				return ErrStopped
			}
			for _, i := range runnable {
				if !failed[i] {
					completed++
				}
			}
			if o.client.Stopped() {
				return ErrStopped
			}
		}
	}
	return nil
}

// runSequentialDAG 依赖成环时的兜底：忽略并行调度，按声明顺序串行执行。
func (o *Orchestrator) runSequentialDAG(task string, plan *planJSON, outputs []string, histCtx string, onEvent func(evType, payload string)) error {
	for i := range plan.Steps {
		if o.client.Stopped() {
			return ErrStopped
		}
		if o.pauseGate(onEvent, pausedInfo{
			StepIndex: i,
			StepTitle: plan.Steps[i].Title,
			Completed: i,
			Total:     len(plan.Steps),
			Message:   fmt.Sprintf("已暂停（已完成 %d/%d 步，步骤「%s」尚未开始）", i, len(plan.Steps), plan.Steps[i].Title),
		}) {
			return ErrStopped
		}
		emitThinking(onEvent, fmt.Sprintf("正在处理第 %d/%d 步 · %s", i+1, len(plan.Steps), plan.Steps[i].Title))
		emit(onEvent, EvStepStart, map[string]int{"index": i})
		out, werr := o.runWorker(task, plan, i, depsOutputs(plan.Steps, outputs, i), "", histCtx, onEvent)
		if werr != nil {
			if o.client.Stopped() {
				return ErrStopped
			}
			emit(onEvent, EvError, map[string]interface{}{"index": i, "message": fmt.Sprintf("步骤%d执行失败: %v", i+1, werr)})
			return werr
		}
		outputs[i] = out
		emit(onEvent, EvStepDone, map[string]interface{}{"index": i, "output": out})
	}
	return nil
}
