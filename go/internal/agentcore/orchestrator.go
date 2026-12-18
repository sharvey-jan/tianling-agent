package agentcore

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"tianling/agent/internal/llm"
	"tianling/agent/internal/rag"
	"tianling/agent/internal/tool"
)

// ErrStopped 表示用户主动停止了编排。
var ErrStopped = errors.New("已停止")

// ErrPlanCancelled 表示用户在计划确认环节取消执行。
var ErrPlanCancelled = errors.New("已取消执行计划")

// orchClient Orchestrator 对 LLM 客户端的最小依赖抽象。
// *llm.Client 天然满足该接口；抽象出来便于单元测试注入假客户端。
type orchClient interface {
	RunWithUsage(router *llm.Router, prompt string, req llm.ChatRequest, onDelta func(string)) (string, []llm.ToolCall, llm.Usage, error)
	Stopped() bool
	Config() llm.Config
}

// Orchestrator 多智能体编排器：Planner（规划）→ Worker（执行）→ Critic（评审）。
// 执行过程通过事件流推送给前端做实时可视化。
type Orchestrator struct {
	client orchClient
	router *llm.Router
	index  *rag.Index
	embed  rag.Embedder
	tools  *tool.Registry

	// 单次运行状态（Run 开始时重置；DAG 并行执行时由 stateMu 保护）
	stateMu        sync.Mutex
	toolMu         sync.Mutex // 串行化工具执行：沙箱/技能工具的内部状态非并发安全
	written        []string   // 本次运行写入沙箱的文件路径（按写入顺序去重）
	toolCalls      int        // 本次运行累计工具调用次数，用于硬性预算
	budgetNotified bool       // 是否已提示「工具调用预算用完」，避免重复刷屏
	usage          llm.Usage  // 本次运行累计 token 用量（Planner/Worker/Critic 全部调用之和）

	// planReviewer 非空时，规划完成后暂停并等待用户确认/修改计划（入参出参为计划 JSON）。
	planReviewer func(planJSON string) (string, error)

	// skillPacks 技能市场启用的技能包，每次运行前由入口层设置（参照 SetPlanReviewer 的按次设置模式）。
	skillPacks []SkillPack

	// memories 用户长期记忆，每次运行前由入口层设置，注入 Worker 的系统提示词（Planner 不需要）。
	memories []string

	// workDir 当前会话工作目录（string，原子值）：注入 Worker 系统提示词，空串表示不指定。
	workDir atomic.Value

	// 暂停控制：Pause() 置位后，执行流在下一个安全暂停点（步骤边界 / 工具轮次边界）
	// 推送 EvPaused 并阻塞，直到 Resume() 或停止信号。Pause/Resume 与 Run 在不同
	// goroutine（JS 同步回调）中调用，用互斥锁保护。
	pauseMu  sync.Mutex
	paused   bool
	resumeCh chan struct{} // 暂停期间阻塞等待；Resume 时 close 广播放行
}

// NewOrchestrator 创建编排器。
func NewOrchestrator(client *llm.Client, router *llm.Router, index *rag.Index, embed rag.Embedder, tools *tool.Registry) *Orchestrator {
	return &Orchestrator{client: client, router: router, index: index, embed: embed, tools: tools}
}

// SetPlanReviewer 设置计划确认回调；传 nil 表示规划后直接执行。
func (o *Orchestrator) SetPlanReviewer(f func(planJSON string) (string, error)) {
	o.planReviewer = f
}

// SetSkillPacks 设置本次运行注入的技能包（每次运行前按 payload 设置）。
func (o *Orchestrator) SetSkillPacks(packs []SkillPack) {
	o.skillPacks = packs
}

// SetMemories 设置本次运行注入的用户长期记忆（每次运行前按 payload 设置）。
func (o *Orchestrator) SetMemories(memories []string) {
	o.memories = memories
}

// SetWorkDir 设置当前会话的工作目录（空串表示不指定）。
func (o *Orchestrator) SetWorkDir(dir string) { o.workDir.Store(strings.TrimSpace(dir)) }

// WorkDir 当前会话工作目录（未设置时为空串）。
func (o *Orchestrator) WorkDir() string {
	if v, ok := o.workDir.Load().(string); ok {
		return v
	}
	return ""
}

// ---- 暂停 / 继续 ----

// pausePollInterval 暂停等待期间轮询停止信号的间隔。
// 流式请求无法被外层 channel 中断，因此用轮询 client.Stopped() 的方式
// 让「暂停后直接停止」也能从暂停等待中退出。
const pausePollInterval = 200 * time.Millisecond

// Pause 请求编排暂停：执行流将在下一个安全暂停点挂起（幂等，返回是否处于暂停态）。
func (o *Orchestrator) Pause() bool {
	o.pauseMu.Lock()
	defer o.pauseMu.Unlock()
	if o.paused {
		return true
	}
	o.paused = true
	o.resumeCh = make(chan struct{})
	return true
}

// Resume 解除暂停。未处于暂停态（含 Run 已结束）时返回 false，绝不阻塞。
func (o *Orchestrator) Resume() bool {
	o.pauseMu.Lock()
	defer o.pauseMu.Unlock()
	if !o.paused {
		return false
	}
	o.paused = false
	if o.resumeCh != nil {
		close(o.resumeCh) // 广播放行所有等待者
		o.resumeCh = nil
	}
	return true
}

// IsPaused 报告是否已请求暂停（可能在暂停点之前的生成途中，尚未真正挂起）。
// 仅供测试观测，业务逻辑不应依赖该状态。
func (o *Orchestrator) IsPaused() bool {
	o.pauseMu.Lock()
	defer o.pauseMu.Unlock()
	return o.paused
}

// clearPause 复位暂停状态：新一轮 Run/RunStep 开始、或停止退出暂停等待时调用。
func (o *Orchestrator) clearPause() {
	o.pauseMu.Lock()
	defer o.pauseMu.Unlock()
	o.paused = false
	if o.resumeCh != nil {
		close(o.resumeCh)
		o.resumeCh = nil
	}
}

// pauseGate 暂停门。处于暂停态时推送 EvPaused 并阻塞，直到 Resume 或停止信号。
// 返回 true 表示因停止信号退出，调用方应中止编排并返回 ErrStopped。
func (o *Orchestrator) pauseGate(onEvent func(evType, payload string), info pausedInfo) bool {
	o.pauseMu.Lock()
	if !o.paused || o.resumeCh == nil {
		o.pauseMu.Unlock()
		return false
	}
	ch := o.resumeCh
	o.pauseMu.Unlock()

	emit(onEvent, EvPaused, info)
	ticker := time.NewTicker(pausePollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ch:
			return false
		case <-ticker.C:
			if o.client.Stopped() {
				o.clearPause()
				return true
			}
		}
	}
}

// 编排事件类型（与前端 OrchEvent 对应）。
const (
	EvPlan      = "plan"       // planJSON
	EvStepStart = "step_start" // {"index":n,"revise":0|1}
	EvStepDelta = "step_delta" // {"index":n,"delta":"..."} 流式增量
	EvStepDone  = "step_done"  // {"index":n,"output":"...","revised":bool}
	EvCritic    = "critic"     // {"pass":bool,"feedback":"..."}
	EvActivity  = "activity"   // Activity：智能体活动流（思考/检索/模型/评审/成果…）
	EvPaused    = "paused"     // pausedInfo：编排已在安全暂停点挂起，等待继续
	EvDone      = "done"       // OrchResult
	EvError     = "error"      // {"index":n,"message":"..."}
)

// pausedInfo EvPaused 事件的载荷：暂停时各步骤的完成状态摘要。
type pausedInfo struct {
	StepIndex int    `json:"stepIndex"` // 暂停位置相关的步骤下标（评审前为 -1）
	StepTitle string `json:"stepTitle"` // 相关步骤标题
	Completed int    `json:"completed"` // 已完成的步骤数
	Total     int    `json:"total"`     // 计划总步骤数
	Message   string `json:"message"`   // 面向用户的暂停说明
}

// Activity 智能体运行过程中的一条活动。
// kind: thinking | kb | model | draft | review | artifact | tool | skill | mcp | web | error
type Activity struct {
	ID     string `json:"id,omitempty"`
	Kind   string `json:"kind"`
	Title  string `json:"title"`
	Detail string `json:"detail,omitempty"`
	Meta   string `json:"meta,omitempty"`
	Status string `json:"status"` // running | done | failed
	Output string `json:"output,omitempty"`
}

// PlanStep 计划中的一个执行步骤。
// Deps 为依赖的前置步骤下标（0-based）；为空表示不依赖任何步骤。
// 全计划的 Deps 都为空时，编排保持旧版按声明顺序串行执行的语义。
type PlanStep struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
	Deps   []int  `json:"deps,omitempty"`
}

type planJSON struct {
	Goal  string     `json:"goal"`
	Steps []PlanStep `json:"steps"`
}

// Artifact 画布文档。
type Artifact struct {
	Title   string `json:"title"`
	Content string `json:"content"`
}

// OrchResult 编排最终结果。
type OrchResult struct {
	Answer   string     `json:"answer"`
	Artifact *Artifact  `json:"artifact"`
	Steps    []PlanStep `json:"steps"`
	Files    []string   `json:"files,omitempty"` // 本次在沙箱中生成的产物路径
	Usage    llm.Usage  `json:"usage"`           // 整次编排累计 token 用量（真实 usage，缺失部分为估算值）
}

const maxWorkers = 6    // 步骤上限，防止计划失控
const maxToolRounds = 4 // 单步内工具调用轮次上限
const maxToolCalls = 60 // 单次运行工具调用总预算（仅作安全兜底，正常任务远低于此值）

// 上下文压缩：按字符估算 token（中文约 2 字符/token），
// 估算值超过预算的 70% 时压缩较早的中间过程，避免超出模型上下文窗口。
const (
	contextBudgetTokens = 32000
	compactTriggerRatio = 0.7
	compactKeepRecent   = 6 // 最近 N 条消息保持完整
)

// Run 执行一次完整编排。
// onEvent(type, payloadJSON) 在每个事件发生时同步回调。
func (o *Orchestrator) Run(task string, history []llm.Message, onEvent func(evType, payload string)) (*OrchResult, error) {
	task = strings.TrimSpace(task)
	if task == "" {
		return nil, fmt.Errorf("任务为空")
	}
	// 重置单次运行状态
	o.written = nil
	o.toolCalls = 0
	o.budgetNotified = false
	o.usage = llm.Usage{}
	// 新一轮开始时自动清除上一轮遗留的暂停状态（如暂停后停止、暂停后未触发到暂停点）
	o.clearPause()
	histCtx := historyContext(history)

	// ---------- 0. 准备外部能力（MCP） ----------
	o.prepareMCP(onEvent)

	// ---------- 0.5 技能包注入 ----------
	if n := countPacks(o.skillPacks); n > 0 {
		emitActivity(onEvent, Activity{
			ID:     "packs",
			Kind:   "skill",
			Title:  "注入技能包",
			Detail: packNames(o.skillPacks),
			Meta:   fmt.Sprintf("%d 个已启用", n),
			Status: "done",
		})
	}

	// ---------- 1. Planner：生成计划 ----------
	emitThinking(onEvent, "正在拆解任务、规划执行步骤…")
	plan, err := o.makePlan(task, histCtx, onEvent)
	if err != nil {
		if o.client.Stopped() {
			return nil, ErrStopped
		}
		return nil, fmt.Errorf("规划失败: %w", err)
	}
	if o.client.Stopped() {
		return nil, ErrStopped
	}
	if len(plan.Steps) == 0 {
		return nil, fmt.Errorf("规划为空")
	}
	if len(plan.Steps) > maxWorkers {
		plan.Steps = plan.Steps[:maxWorkers]
	}
	normalizeDeps(plan.Steps)
	// 计划确认：用户可在此修改步骤、增删或取消执行
	emit(onEvent, EvPlan, plan)
	if o.planReviewer != nil {
		emitThinking(onEvent, "计划已生成，等待你确认执行…")
		raw, _ := json.Marshal(plan)
		revisedRaw, rerr := o.planReviewer(string(raw))
		if rerr != nil {
			return nil, ErrPlanCancelled
		}
		if strings.TrimSpace(revisedRaw) != "" {
			var revised planJSON
			if json.Unmarshal([]byte(revisedRaw), &revised) == nil && len(revised.Steps) > 0 {
				if strings.TrimSpace(revised.Goal) == "" {
					revised.Goal = plan.Goal
				}
				plan = &revised
			}
		}
		if len(plan.Steps) > maxWorkers {
			plan.Steps = plan.Steps[:maxWorkers]
		}
		normalizeDeps(plan.Steps)
	}
	// 末尾固定追加汇总步骤：产出最终成果（Artifact）。
	// DAG 计划下汇总步骤依赖全部前序步骤，确保它最后执行。
	dagMode := planHasDeps(plan.Steps)
	summary := PlanStep{
		Title:  "汇总最终成果",
		Detail: "整合以上所有步骤的结果，输出结构化、可直接使用的最终文档（Markdown 格式，含标题与分节）",
	}
	if dagMode {
		summary.Deps = make([]int, len(plan.Steps))
		for i := range plan.Steps {
			summary.Deps[i] = i
		}
	}
	plan.Steps = append(plan.Steps, summary)
	emit(onEvent, EvPlan, plan)
	emitThinking(onEvent, fmt.Sprintf("已规划 %d 个步骤，开始执行", len(plan.Steps)))

	// ---------- 2. Worker：执行（无依赖时按声明顺序串行；有依赖时按拓扑分批并行） ----------
	outputs := make([]string, len(plan.Steps))
	if dagMode {
		// 并行 Worker 会从多个 goroutine 推送事件，这里串行化对前端的回调
		var evMu sync.Mutex
		safeEvent := func(evType, payload string) {
			if onEvent == nil {
				return
			}
			evMu.Lock()
			defer evMu.Unlock()
			onEvent(evType, payload)
		}
		if err := o.runDAG(task, plan, outputs, histCtx, safeEvent); err != nil {
			return nil, err
		}
	} else {
		for i := range plan.Steps {
			if o.client.Stopped() {
				return nil, ErrStopped
			}
			// 安全暂停点：步骤开始前（上一步骤已完整落定，不在流式生成中间停）
			if o.pauseGate(onEvent, pausedInfo{
				StepIndex: i,
				StepTitle: plan.Steps[i].Title,
				Completed: i,
				Total:     len(plan.Steps),
				Message:   fmt.Sprintf("已暂停（已完成 %d/%d 步，步骤「%s」尚未开始）", i, len(plan.Steps), plan.Steps[i].Title),
			}) {
				return nil, ErrStopped
			}
			emitThinking(onEvent, fmt.Sprintf("正在处理第 %d/%d 步 · %s", i+1, len(plan.Steps), plan.Steps[i].Title))
			emit(onEvent, EvStepStart, map[string]int{"index": i})
			out, err := o.runWorker(task, plan, i, outputs[:i], "", histCtx, onEvent)
			if err != nil {
				if o.client.Stopped() {
					return nil, ErrStopped
				}
				emit(onEvent, EvError, map[string]interface{}{"index": i, "message": fmt.Sprintf("步骤%d执行失败: %v", i+1, err)})
				return nil, err
			}
			outputs[i] = out
			emit(onEvent, EvStepDone, map[string]interface{}{"index": i, "output": out})
		}
	}

	// ---------- 3. Critic：评审 + 一轮修订 ----------
	answer := outputs[len(outputs)-1]
	if o.client.Stopped() {
		return nil, ErrStopped
	}
	// 安全暂停点：评审前（所有步骤已完成落定）
	if o.pauseGate(onEvent, pausedInfo{
		StepIndex: -1,
		StepTitle: "成果评审",
		Completed: len(plan.Steps),
		Total:     len(plan.Steps),
		Message:   fmt.Sprintf("已暂停（全部 %d 个步骤已完成，等待成果评审）", len(plan.Steps)),
	}) {
		return nil, ErrStopped
	}
	emitThinking(onEvent, "正在评审成果的完整性与准确性…")
	verdict, feedback := o.review(task, plan, outputs, histCtx, onEvent)
	if o.client.Stopped() {
		return nil, ErrStopped
	}
	emit(onEvent, EvCritic, map[string]interface{}{"pass": verdict, "feedback": feedback})
	if !verdict {
		last := len(plan.Steps) - 1
		emitThinking(onEvent, "按评审意见修订汇总成果…")
		emit(onEvent, EvStepStart, map[string]interface{}{"index": last, "revise": 1})
		if revised, err := o.runWorker(task, plan, last, outputs[:last], feedback, histCtx, onEvent); err == nil && strings.TrimSpace(revised) != "" {
			answer = revised
		}
		emit(onEvent, EvStepDone, map[string]interface{}{"index": last, "output": answer, "revised": true})
	}
	if o.client.Stopped() {
		return nil, ErrStopped
	}

	emitThinking(onEvent, "正在整理最终成果…")
	// 兜底：无论哪一步出了岔子，都必须给用户一个可读的交付说明
	answer = strings.TrimSpace(answer)
	if answer == "" {
		answer = fallbackAnswer(plan, outputs)
	}
	if len(o.written) > 0 {
		answer += "\n\n---\n\n**本次生成的文件（位于沙箱，可在下方查看或下载）**\n"
		for _, f := range o.written {
			answer += fmt.Sprintf("- `%s`\n", f)
		}
		answer = strings.TrimRight(answer, "\n")
	}

	res := &OrchResult{
		Answer: answer,
		Steps:  plan.Steps,
		Files:  o.written,
		Usage:  o.usage,
	}
	if strings.TrimSpace(answer) != "" {
		res.Artifact = &Artifact{
			Title:   firstLineOrDefault(plan.Goal, task),
			Content: answer,
		}
		emitActivity(onEvent, Activity{
			ID:     "artifact",
			Kind:   "artifact",
			Title:  "生成最终成果",
			Detail: res.Artifact.Title,
			Meta:   fmt.Sprintf("%d 字 · %d 个文件", len([]rune(answer)), len(o.written)),
			Status: "done",
		})
	}
	emitThinking(onEvent, "全部完成")
	emit(onEvent, EvDone, res)
	return res, nil
}

// RunStep 重跑单个失败步骤（跳过 Planner 与 Critic）：
// 只执行 planRaw 计划中第 stepIndex 步的 Worker，复用 runWorker（含知识库检索、
// 技能包、长期记忆、工具轮次与暂停门）。事件流与完整编排一致（step_start /
// step_delta / step_done / error / activity），但不发 plan 事件，便于前端在
// 既有执行图上原位更新。
// 返回 OrchResult：Answer=该步骤输出，Steps=仅该步骤，Files=本次该步骤写入的文件。
// prevOutputs 为已有产出（可为空）：DAG 计划下取该步骤 deps 对应的产出，
// 无依赖的旧版计划下取「前 i 步」产出，注入 Worker 提示词做上下文。
func (o *Orchestrator) RunStep(task string, planRaw []byte, stepIndex int, prevOutputs []string, history []llm.Message, onEvent func(evType, payload string)) (*OrchResult, error) {
	// 重置单次运行状态（与 Run 相同），并清除上一轮遗留的暂停状态
	o.written = nil
	o.toolCalls = 0
	o.budgetNotified = false
	o.usage = llm.Usage{}
	o.clearPause()

	plan, err := parsePlanJSON(string(planRaw))
	if err != nil {
		return nil, err
	}
	if stepIndex < 0 || stepIndex >= len(plan.Steps) {
		return nil, fmt.Errorf("步骤索引越界: %d（共 %d 步）", stepIndex, len(plan.Steps))
	}
	if len(plan.Steps[stepIndex].Deps) > 0 {
		// DAG 计划：只注入该步骤依赖的产出（调用方传入完整 outputs 数组）
		prevOutputs = depsOutputs(plan.Steps, prevOutputs, stepIndex)
	} else if len(prevOutputs) > stepIndex {
		// 旧版计划：保持「前 i 步产出」语义
		prevOutputs = prevOutputs[:stepIndex]
	}
	histCtx := historyContext(history)

	o.prepareMCP(onEvent)
	emitThinking(onEvent, fmt.Sprintf("正在重跑步骤 %d/%d · %s", stepIndex+1, len(plan.Steps), plan.Steps[stepIndex].Title))
	emit(onEvent, EvStepStart, map[string]interface{}{"index": stepIndex})
	out, werr := o.runWorker(task, plan, stepIndex, prevOutputs, "", histCtx, onEvent)
	if werr != nil {
		if o.client.Stopped() {
			return nil, ErrStopped
		}
		emit(onEvent, EvError, map[string]interface{}{"index": stepIndex, "message": fmt.Sprintf("步骤%d执行失败: %v", stepIndex+1, werr)})
		return nil, werr
	}
	emit(onEvent, EvStepDone, map[string]interface{}{"index": stepIndex, "output": out})

	answer := strings.TrimSpace(out)
	if answer == "" {
		answer = "该步骤重跑后未返回文本内容。"
	}
	return &OrchResult{
		Answer: answer,
		Steps:  []PlanStep{plan.Steps[stepIndex]},
		Files:  o.written,
		Usage:  o.usage,
	}, nil
}

// fallbackAnswer 当汇总步骤没有产出时，用各步骤结果拼出交付说明。
func fallbackAnswer(plan *planJSON, outputs []string) string {
	var sb strings.Builder
	sb.WriteString("任务已执行完成。以下是各步骤的工作结果：\n")
	hasContent := false
	for i, out := range outputs {
		if strings.TrimSpace(out) == "" {
			continue
		}
		hasContent = true
		title := fmt.Sprintf("步骤 %d", i+1)
		if i < len(plan.Steps) && plan.Steps[i].Title != "" {
			title = plan.Steps[i].Title
		}
		fmt.Fprintf(&sb, "\n## %s\n\n%s\n", title, strings.TrimSpace(out))
	}
	if !hasContent {
		sb.WriteString("\n模型本次未返回可展示的文本内容。你可以重试该任务，或切换到智能对话模式重新提问。")
	}
	return strings.TrimSpace(sb.String())
}

func emit(onEvent func(evType, payload string), evType string, payload interface{}) {
	if onEvent == nil {
		return
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	onEvent(evType, string(raw))
}

// emitActivity 推送一条活动流事件。
func emitActivity(onEvent func(evType, payload string), a Activity) {
	emit(onEvent, EvActivity, a)
}

// emitThinking 更新单行「思考/状态」文案（前端原地覆盖显示）。
func emitThinking(onEvent func(evType, payload string), text string) {
	emitActivity(onEvent, Activity{ID: "think", Kind: "thinking", Title: text, Detail: text, Status: "running"})
}

// streamChat 按路由决策发起流式请求（主通道失败自动降级）。
func (o *Orchestrator) streamChat(prompt string, req llm.ChatRequest, onDelta func(string)) (string, llm.Usage, error) {
	out, _, usage, err := o.streamChatTools(prompt, req, onDelta)
	return out, usage, err
}

// streamChatTools 与 streamChat 相同，但同时返回模型请求的工具调用，
// 并把每次调用的 token 用量累计到本次编排。
func (o *Orchestrator) streamChatTools(prompt string, req llm.ChatRequest, onDelta func(string)) (string, []llm.ToolCall, llm.Usage, error) {
	out, calls, usage, err := o.client.RunWithUsage(o.router, prompt, req, onDelta)
	o.addUsage(usage)
	return out, calls, usage, err
}

// addUsage 累计本次编排已消耗的 token（DAG 并行 Worker 可能并发调用）。
func (o *Orchestrator) addUsage(u llm.Usage) {
	o.stateMu.Lock()
	defer o.stateMu.Unlock()
	o.usage.Add(u)
}

// prepareMCP 按配置连接 MCP 服务并刷新其工具。
func (o *Orchestrator) prepareMCP(onEvent func(evType, payload string)) {
	if o.tools == nil {
		return
	}
	cfg := o.client.Config()
	if strings.TrimSpace(cfg.MCPServers) == "" {
		return
	}
	emitActivity(onEvent, Activity{ID: "mcp", Kind: "mcp", Title: "连接 MCP 服务", Status: "running"})
	n, errs := o.tools.LoadMCP(cfg.MCPServers)
	if len(errs) > 0 {
		emitActivity(onEvent, Activity{
			ID:     "mcp",
			Kind:   "mcp",
			Title:  "连接 MCP 服务",
			Detail: strings.Join(errs, "；"),
			Meta:   fmt.Sprintf("%d 个工具", n),
			Status: "failed",
		})
		return
	}
	emitActivity(onEvent, Activity{
		ID:     "mcp",
		Kind:   "mcp",
		Title:  "连接 MCP 服务",
		Meta:   fmt.Sprintf("%d 个工具", n),
		Status: "done",
	})
}

// estTokens 粗略估算消息占用的 token 数（中文约 2 字符/token，图片按固定值计）。
func estTokens(msgs []llm.Message) int {
	n := 0
	for _, m := range msgs {
		n += 4 // 角色与分隔符开销
		n += len([]rune(m.Content))/2 + 1
		n += len(m.Images) * 800
		for _, tc := range m.ToolCalls {
			n += len([]rune(tc.Function.Name))/2 + len([]rune(tc.Function.Arguments))/2
		}
	}
	return n
}

// compactMessages 在估算 token 超过预算 70% 时压缩较早的中间过程：
// 保留系统提示与最近若干条消息，将更早的工具结果与助手输出截断为摘要。
// 返回压缩后的消息；确实压缩了内容时会向前端推送一条「压缩上下文」活动。
func (o *Orchestrator) compactMessages(msgs []llm.Message, onEvent func(evType, payload string)) []llm.Message {
	before := estTokens(msgs)
	if before < int(float64(contextBudgetTokens)*compactTriggerRatio) {
		return msgs
	}
	out := clipOldMessages(msgs, compactKeepRecent)
	after := estTokens(out)
	if after < before {
		emitActivity(onEvent, Activity{
			ID:     "compact",
			Kind:   "context",
			Title:  "压缩上下文",
			Detail: "较早的中间过程已折叠，保留结论与最近对话",
			Meta:   fmt.Sprintf("%.1fk → %.1fk tokens", float64(before)/1000, float64(after)/1000),
			Status: "done",
		})
	}
	return out
}

// clipOldMessages 规则截断：保留系统提示与最近 keepRecent 条消息，
// 更早的工具结果、助手输出与用户内容按字数截断为摘要。
// 只缩短内容、不丢弃消息，工具调用与工具结果的配对保持有效。
func clipOldMessages(msgs []llm.Message, keepRecent int) []llm.Message {
	keepFrom := len(msgs) - keepRecent
	if keepFrom < 0 {
		keepFrom = 0
	}
	out := make([]llm.Message, 0, len(msgs))
	for i, m := range msgs {
		if i >= keepFrom || m.Role == "system" {
			out = append(out, m)
			continue
		}
		switch m.Role {
		case "tool":
			if len([]rune(m.Content)) > 240 {
				m.Content = clip(m.Content, 240) + "…（更早的工具结果已压缩）"
			}
		case "assistant":
			if len([]rune(m.Content)) > 400 {
				m.Content = clip(m.Content, 400) + "…（更早的中间输出已压缩）"
			}
		default:
			if len([]rune(m.Content)) > 800 {
				m.Content = clip(m.Content, 800) + "…（较早内容已压缩）"
			}
		}
		out = append(out, m)
	}
	return out
}

// historyContext 把会话历史压成简短文本，供 Planner/Worker/Critic 感知多轮上下文。
func historyContext(history []llm.Message) string {
	if len(history) == 0 {
		return ""
	}
	const maxMsgs = 8
	const maxEach = 400
	const maxTotal = 3000
	msgs := history
	if len(msgs) > maxMsgs {
		msgs = msgs[len(msgs)-maxMsgs:]
	}
	var sb strings.Builder
	for _, m := range msgs {
		if strings.TrimSpace(m.Content) == "" {
			continue
		}
		role := "用户"
		if m.Role == "assistant" {
			role = "助手"
		}
		fmt.Fprintf(&sb, "\n%s：%s", role, clip(m.Content, maxEach))
	}
	out := sb.String()
	if len(out) > maxTotal {
		out = out[len(out)-maxTotal:]
	}
	return strings.TrimPrefix(out, "\n")
}

// makePlan 调用 Planner 生成结构化计划（JSON）。技能包注入用户消息，
// 让规划器在拆解步骤时就把技能包的输出要求纳入考量。
// heartbeatDelta 节流回调：Planner/Critic 等长流式阶段没有边界事件，前端看门狗
// 会因长时间收不到事件而误判悬挂——这里每 8 秒发一次 thinking 心跳证明流还活着。
func heartbeatDelta(onEvent func(evType, payload string), msg string, onDelta func(string)) func(string) {
	var last time.Time
	return func(d string) {
		if onDelta != nil {
			onDelta(d)
		}
		if onEvent == nil {
			return
		}
		if now := time.Now(); now.Sub(last) >= 8*time.Second {
			last = now
			emitThinking(onEvent, msg)
		}
	}
}

func (o *Orchestrator) makePlan(task, histCtx string, onEvent func(evType, payload string)) (*planJSON, error) {
	messages := []llm.Message{
		{Role: "system", Content: `你是办公任务的规划器(Planner)。把用户任务拆解为 2-5 个可执行步骤。
只输出 JSON，格式：
{"goal":"任务目标一句话","steps":[{"title":"步骤标题","detail":"该步骤要做什么、产出什么","deps":[0]}]}
要求：
- 步骤具体可执行，共 2-5 个；
- deps 是当前步骤确实需要的前序步骤下标（0 开始，可多个），用于并行调度：只有真正需要前序产出时才填写，无依赖时输出空数组 [];
- 不要输出多余文字。
示例：任务「调研两家竞品并写对比报告」
{"goal":"完成竞品对比报告","steps":[{"title":"调研竞品A","detail":"收集A的功能与价格","deps":[]},{"title":"调研竞品B","detail":"收集B的功能与价格","deps":[]},{"title":"对比分析","detail":"对比A与B，形成结论","deps":[0,1]},{"title":"撰写报告","detail":"基于对比结论成稿","deps":[2]}]}`},
		{Role: "user", Content: task + histBlock(histCtx) + skillPackBlock(o.skillPacks)},
	}
	raw, _, err := o.streamChat(task, llm.ChatRequest{Messages: messages, Temperature: 0.2},
		heartbeatDelta(onEvent, "正在拆解任务、规划执行步骤…", nil))
	if err != nil {
		return nil, err
	}
	return parsePlanJSON(raw)
}

// runWorker 执行单个步骤（流式，增量通过 step_delta 推送）。
// reviseFeedback 非空表示按评审意见重做该步骤。
func (o *Orchestrator) runWorker(task string, plan *planJSON, idx int, prevOutputs []string, reviseFeedback string, histCtx string, onEvent func(evType, payload string)) (string, error) {
	step := plan.Steps[idx]
	query := step.Title + " " + step.Detail

	// 检索增强：注入本地知识库相关片段
	var hits []rag.Hit
	if o.index != nil {
		emitActivity(onEvent, Activity{ID: fmt.Sprintf("kb-%d", idx), Kind: "kb", Title: "检索知识库", Detail: query, Status: "running"})
		hits = o.index.Search(query, 3, o.embed)
		meta := "未命中"
		if len(hits) > 0 {
			meta = fmt.Sprintf("命中 %d 条片段", len(hits))
		}
		emitActivity(onEvent, Activity{ID: fmt.Sprintf("kb-%d", idx), Kind: "kb", Title: "检索知识库", Detail: query, Meta: meta, Status: "done"})
	}

	sys := fmt.Sprintf(`你是办公智能体的执行者(Worker)，负责完成多步骤计划中的第%d步。
任务目标：%s
你的步骤：%s（%s）`, idx+1, plan.Goal, step.Title, step.Detail)
	// 原始任务注入：任务文本含用户原话与附件内容（步骤详情只是 Planner 的拆解摘要，
	// 不带附件正文——不注入原始任务，执行时模型就"不知道用户上传了文件"）
	if clipped := clipTask(task); clipped != "" {
		sys += "\n\n【原始任务】（用户原话，含附件内容，执行时以此为事实依据）\n" + clipped
	}
	if len(prevOutputs) > 0 {
		sys += "\n\n【前置步骤产出】"
		// DAG 步骤的 prevOutputs 与 deps 顺序对齐；旧版计划则与「前 i 步」对齐
		sys += stepsDigest(plan.Steps, sortedDeps(plan.Steps, idx), prevOutputs, 800, false)
	}
	if len(hits) > 0 {
		sys += "\n\n【参考上下文】（来自本地知识库）"
		for i, h := range hits {
			sys += fmt.Sprintf("\n[%d] 来源: %s\n%s", i+1, h.Doc, h.Chunk.Text)
		}
	}
	// 技能包注入：Worker 按启用的技能包要求组织产出
	sys += skillPackBlock(o.skillPacks)
	// 长期记忆注入：Worker 感知跨会话的用户偏好与关键事实（Planner 不需要）
	sys += memoryBlock(o.memories)
	// 会话工作目录：Worker 的本机工具据此取默认目录
	sys += workDirBlock(o.WorkDir())
	if histCtx != "" {
		sys += "\n\n【对话历史】（此前会话背景，供参考）\n" + histCtx
	}
	sys += "\n\n直接输出该步骤的工作成果，不要复述指令。"

	userMsg := step.Detail
	if reviseFeedback != "" {
		userMsg = fmt.Sprintf("%s\n\n【评审意见，请据此修订】%s", step.Detail, reviseFeedback)
	}

	messages := []llm.Message{
		{Role: "system", Content: sys},
		{Role: "user", Content: userMsg},
	}
	onDelta := func(s string) {
		emit(onEvent, EvStepDelta, map[string]interface{}{"index": idx, "delta": s})
	}

	req := llm.ChatRequest{Messages: messages, Temperature: 0.6}
	if o.tools != nil {
		if defs := o.tools.Defs(); len(defs) > 0 {
			req.Tools = defs
		}
	}

	actID := fmt.Sprintf("model-%d", idx)
	actTitle := "模型生成"
	if reviseFeedback != "" {
		actTitle = "模型修订"
	}
	emitActivity(onEvent, Activity{ID: actID, Kind: "model", Title: actTitle, Detail: step.Title, Status: "running"})

	var output string
	for round := 0; round < maxToolRounds; round++ {
		// 安全暂停点：工具轮次边界。仅在模型未在流式生成中时挂起，
		// 下一轮模型请求开始前阻塞，避免请求悬挂。
		if o.pauseGate(onEvent, pausedInfo{
			StepIndex: idx,
			StepTitle: step.Title,
			Completed: len(prevOutputs),
			Total:     len(plan.Steps),
			Message:   fmt.Sprintf("已暂停（步骤「%s」执行中，处于工具调用轮次间隙）", step.Title),
		}) {
			return "", ErrStopped
		}
		// 上下文接近预算时自动压缩较早的中间过程
		req.Messages = o.compactMessages(req.Messages, onEvent)
		out, calls, _, err := o.streamChatTools(step.Detail, req, onDelta)
		if err != nil {
			emitActivity(onEvent, Activity{ID: actID, Kind: "model", Title: actTitle, Detail: step.Title, Meta: "生成失败", Status: "failed"})
			return out, err
		}
		output = out
		if len(calls) == 0 {
			break
		}
		// 记录助手消息（含工具调用），执行工具后把结果回传给模型继续生成
		req.Messages = append(req.Messages, llm.Message{Role: "assistant", Content: out, ToolCalls: calls})
		var roundImages []string
		for _, c := range calls {
			var result string
			o.stateMu.Lock()
			if o.toolCalls >= maxToolCalls {
				notify := !o.budgetNotified
				o.budgetNotified = true
				executed := o.toolCalls
				o.stateMu.Unlock()
				// 安全兜底触发：不再执行工具，引导模型收敛
				if notify {
					emitActivity(onEvent, Activity{
						ID:     "budget",
						Kind:   "context",
						Title:  "工具调用已达安全上限",
						Detail: fmt.Sprintf("本次已执行 %d 次工具调用，模型将基于已有信息收尾", executed),
						Status: "done",
					})
				}
				result = "本次运行的工具调用次数已达安全上限，请直接基于已获取的信息给出结论，不要再调用工具。"
			} else {
				o.toolCalls++
				o.stateMu.Unlock()
				// 沙箱等工具内部状态无锁，DAG 并行 Worker 下串行执行工具调用
				o.toolMu.Lock()
				var imgs []string
				result, imgs = o.execTool(idx, c, onEvent)
				o.toolMu.Unlock()
				roundImages = append(roundImages, imgs...)
			}
			req.Messages = append(req.Messages, llm.Message{Role: "tool", ToolCallID: c.ID, Content: result})
		}
		// 图片统一排在本轮全部工具结果之后，避免打断「工具调用 → 工具结果」的配对
		req.Messages = appendToolImages(req.Messages, roundImages)
	}

	// 轮次耗尽（或模型只调工具没输出文本）时，强制做一次不带工具的收尾生成
	if strings.TrimSpace(output) == "" {
		req.Tools = nil
		req.Messages = append(req.Messages, llm.Message{
			Role:    "user",
			Content: "请基于以上已获得的工具结果，直接给出本步骤的结论与产出，不要再调用工具。",
		})
		if final, _, _, ferr := o.streamChatTools(step.Detail, req, onDelta); ferr == nil {
			output = final
		}
	}

	emitActivity(onEvent, Activity{
		ID:     actID,
		Kind:   "model",
		Title:  actTitle,
		Detail: step.Title,
		Meta:   fmt.Sprintf("%d 字", len([]rune(output))),
		Status: "done",
	})
	return output, nil
}

// execTool 执行一次工具调用，并把调用过程作为活动流推送；返回给模型的结果文本与图片。
func (o *Orchestrator) execTool(stepIdx int, call llm.ToolCall, onEvent func(evType, payload string)) (string, []string) {
	var args map[string]any
	if s := strings.TrimSpace(call.Function.Arguments); s != "" {
		_ = json.Unmarshal([]byte(s), &args)
	}
	if args == nil {
		args = map[string]any{}
	}

	kind := "tool"
	display := call.Function.Name
	var t tool.Tool
	if o.tools != nil {
		if found, ok := o.tools.Get(call.Function.Name); ok {
			t = found
			kind = string(found.Kind())
			display = found.Display()
		}
	}
	actID := fmt.Sprintf("call-%d-%s", stepIdx, call.ID)
	detail := tool.SummarizeArgs(args)
	if detail == "" && kind == "file" {
		detail = toolPath(args)
		if detail == "" {
			detail = "/"
		}
	}
	emitActivity(onEvent, Activity{
		ID:     actID,
		Kind:   kind,
		Title:  display,
		Detail: detail,
		Status: "running",
	})
	if t == nil {
		emitActivity(onEvent, Activity{ID: actID, Kind: kind, Title: display, Meta: "未知工具", Status: "failed"})
		return "错误：不存在名为 " + call.Function.Name + " 的工具", nil
	}
	out, imgs, err := tool.RunRich(t, args)
	if err != nil {
		emitActivity(onEvent, Activity{ID: actID, Kind: kind, Title: display, Meta: "调用失败", Detail: err.Error(), Status: "failed"})
		return "工具调用失败：" + err.Error(), nil
	}
	// 记录沙箱产物，便于最终结果给出查看/下载入口
	switch call.Function.Name {
	case "fs_write":
		if p := toolPath(args); p != "" {
			o.markWritten(p)
		}
	case "fs_remove":
		if p := toolPath(args); p != "" && !strings.Contains(out, "取消") {
			o.unmarkWritten(p)
		}
	}
	emitActivity(onEvent, Activity{
		ID:     actID,
		Kind:   kind,
		Title:  display,
		Detail: detail,
		Meta:   fmt.Sprintf("%d 字", len([]rune(out))),
		Status: "done",
		Output: clip(out, 1200),
	})
	return clip(out, 6000), imgs
}

// toolPath 读取工具参数中的 path 字段。
func toolPath(args map[string]any) string {
	if v, ok := args["path"].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

func (o *Orchestrator) markWritten(path string) {
	o.stateMu.Lock()
	defer o.stateMu.Unlock()
	for _, p := range o.written {
		if p == path {
			return
		}
	}
	o.written = append(o.written, path)
}

func (o *Orchestrator) unmarkWritten(path string) {
	o.stateMu.Lock()
	defer o.stateMu.Unlock()
	kept := o.written[:0]
	for _, p := range o.written {
		if p != path {
			kept = append(kept, p)
		}
	}
	o.written = kept
}

// review Critic 评审最终成果。评审不可用时放行，不阻塞主流程。
func (o *Orchestrator) review(task string, plan *planJSON, outputs []string, histCtx string, onEvent func(evType, payload string)) (bool, string) {
	var sb strings.Builder
	sb.WriteString(stepsDigest(plan.Steps, nil, outputs, 1000, true))
	messages := []llm.Message{
		{Role: "system", Content: `你是质量评审员(Critic)。对照任务目标检查工作成果是否完整、准确、可直接使用。
只输出 JSON：{"pass":true} 或 {"pass":false,"feedback":"需要修订的具体意见"}。不要输出多余文字。`},
		{Role: "user", Content: fmt.Sprintf("【原始任务】%s\n\n【任务目标】%s%s\n\n【工作成果】%s", clipTask(task), plan.Goal, histBlock(histCtx), sb.String())},
	}
	raw, _, err := o.streamChat(task, llm.ChatRequest{Messages: messages, Temperature: 0.1},
		heartbeatDelta(onEvent, "正在评审成果的完整性与准确性…", nil))
	if err != nil {
		emitActivity(onEvent, Activity{ID: "review", Kind: "review", Title: "质量评审", Meta: "评审跳过", Status: "done"})
		return true, ""
	}
	var v struct {
		Pass     bool   `json:"pass"`
		Feedback string `json:"feedback"`
	}
	if err := json.Unmarshal([]byte(extractJSON(raw)), &v); err != nil {
		emitActivity(onEvent, Activity{ID: "review", Kind: "review", Title: "质量评审", Meta: "评审跳过", Status: "done"})
		return true, ""
	}
	pass := v.Pass || v.Feedback == ""
	meta := "通过"
	if !pass {
		meta = "要求修订"
	}
	emitActivity(onEvent, Activity{ID: "review", Kind: "review", Title: "质量评审", Detail: v.Feedback, Meta: meta, Status: "done"})
	return pass, v.Feedback
}

// ---- 工具函数 ----

// stepsDigest 把步骤产出拼成「[步骤N·标题] + 产出」区块，供 Worker 提示词与 Critic 评审复用。
// indexes 与 outputs 按下标对齐，给出每条产出对应的步骤下标（决定编号与标题）；
// indexes 缺省或越界时按输出顺序编号，标题取对应步骤（不存在则为空）。
// limit 为单条产出的截断长度；trailingNewline 控制每个条目末尾是否带回车换行
// （Worker 提示词紧凑排列，Critic 评审按段落分隔）。
func stepsDigest(steps []PlanStep, indexes []int, outputs []string, limit int, trailingNewline bool) string {
	var sb strings.Builder
	for i, out := range outputs {
		src := i
		if i < len(indexes) {
			src = indexes[i]
		}
		title := ""
		if src >= 0 && src < len(steps) {
			title = steps[src].Title
		}
		fmt.Fprintf(&sb, "\n[步骤%d·%s]\n%s", src+1, title, clip(out, limit))
		if trailingNewline {
			sb.WriteString("\n")
		}
	}
	return sb.String()
}

// histBlock 把历史上下文包成可拼接的块，空历史返回空串。
func histBlock(histCtx string) string {
	if histCtx == "" {
		return ""
	}
	return "\n\n【对话历史】（此前会话背景，供参考）\n" + histCtx
}

func parsePlanJSON(raw string) (*planJSON, error) {
	s := extractJSON(raw)
	var p planJSON
	if err := json.Unmarshal([]byte(s), &p); err != nil {
		return nil, fmt.Errorf("计划 JSON 解析失败: %w", err)
	}
	if p.Goal == "" {
		p.Goal = "未命名任务"
	}
	return &p, nil
}

// extractJSON 从模型输出中截取首个 JSON 对象（容忍代码围栏与前后缀文本）。
func extractJSON(s string) string {
	start := strings.Index(s, "{")
	end := strings.LastIndex(s, "}")
	if start >= 0 && end > start {
		return s[start : end+1]
	}
	return s
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// maxTaskInject 原始任务注入 Worker/Critic 提示词的最大字符数。
// 任务文本可能携带附件正文（前端单附件上限 2 万字），全量注入会挤爆每一步
// 的上下文窗口；超长部分交给知识库/Planner 摘要承载。
const maxTaskInject = 6000

// clipTask 裁剪原始任务文本用于注入提示词；空任务返回空串（不注入）。
func clipTask(task string) string {
	task = strings.TrimSpace(task)
	if task == "" {
		return ""
	}
	return clip(task, maxTaskInject)
}

func firstLineOrDefault(s, fallback string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return fallback
	}
	if i := strings.IndexAny(s, "\n\r"); i > 0 {
		s = s[:i]
	}
	r := []rune(s)
	if len(r) > 30 {
		s = string(r[:30])
	}
	return s
}
