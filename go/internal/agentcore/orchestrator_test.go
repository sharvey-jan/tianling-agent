package agentcore

import (
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"tianling/agent/internal/llm"
)

func TestFallbackAnswerBuildsFromSteps(t *testing.T) {
	plan := &planJSON{Goal: "写方案", Steps: []PlanStep{
		{Title: "调研", Detail: "查资料"},
		{Title: "成稿", Detail: "写出来"},
		{Title: "汇总最终成果", Detail: "整理"},
	}}
	out := fallbackAnswer(plan, []string{"调研结论 A", "成稿内容 C", ""})
	if !strings.Contains(out, "调研结论 A") || !strings.Contains(out, "成稿内容 C") {
		t.Fatalf("应包含各步骤产出，got %q", out)
	}
	if !strings.Contains(out, "## 调研") || !strings.Contains(out, "## 成稿") {
		t.Fatalf("应使用步骤标题作为小节，got %q", out)
	}
	// 空步骤不应生成空小节
	if strings.Contains(out, "## 汇总最终成果") {
		t.Fatalf("空步骤不应输出小节，got %q", out)
	}
}

func TestFallbackAnswerAllEmpty(t *testing.T) {
	plan := &planJSON{Goal: "x", Steps: []PlanStep{{Title: "a"}}}
	out := fallbackAnswer(plan, []string{"", "   "})
	if !strings.Contains(out, "未返回") {
		t.Fatalf("全部为空时应给出明确说明，got %q", out)
	}
	if strings.TrimSpace(out) == "" {
		t.Fatal("兜底答案不能为空")
	}
}

func TestToolPath(t *testing.T) {
	if got := toolPath(map[string]any{"path": " /a/b.md "}); got != "/a/b.md" {
		t.Fatalf("toolPath = %q", got)
	}
	if got := toolPath(map[string]any{}); got != "" {
		t.Fatalf("缺少 path 应返回空，got %q", got)
	}
}

func TestMarkWrittenDedup(t *testing.T) {
	o := &Orchestrator{}
	o.markWritten("/a.md")
	o.markWritten("/a.md")
	o.markWritten("/b.md")
	if len(o.written) != 2 {
		t.Fatalf("写入文件应去重，got %v", o.written)
	}
	o.unmarkWritten("/a.md")
	if len(o.written) != 1 || o.written[0] != "/b.md" {
		t.Fatalf("移除后应只剩 /b.md，got %v", o.written)
	}
}

func TestAddUsageAccumulatesAcrossCalls(t *testing.T) {
	o := &Orchestrator{}
	// 编排里 Planner/Worker/Critic 的多次调用应累计到 o.usage
	o.addUsage(llm.Usage{PromptTokens: 100, CompletionTokens: 50})
	o.addUsage(llm.Usage{PromptTokens: 30, CompletionTokens: 20, Estimated: true})
	if o.usage.PromptTokens != 130 || o.usage.CompletionTokens != 70 {
		t.Fatalf("应累计各次调用用量，got %+v", o.usage)
	}
	if !o.usage.Estimated {
		t.Fatal("含估算部分时应标记 Estimated")
	}
}

func TestEstTokensGrowsWithContent(t *testing.T) {
	small := []llm.Message{{Role: "user", Content: "hi"}}
	big := []llm.Message{{Role: "user", Content: strings.Repeat("很长的内容", 2000)}}
	if estTokens(big) <= estTokens(small) {
		t.Fatal("内容越长估算 token 应越多")
	}
}

func TestCompactMessagesUnderBudgetUnchanged(t *testing.T) {
	o := &Orchestrator{}
	msgs := []llm.Message{
		{Role: "system", Content: "sys"},
		{Role: "tool", Content: "短结果"},
	}
	var events []string
	out := o.compactMessages(msgs, func(t, p string) { events = append(events, t) })
	if len(out) != len(msgs) || out[1].Content != "短结果" {
		t.Fatalf("未超预算不应修改消息，got %+v", out)
	}
	if len(events) != 0 {
		t.Fatalf("未压缩不应推送活动，got %v", events)
	}
}

func TestCompactMessagesCompressesOldContext(t *testing.T) {
	o := &Orchestrator{}
	// 构造 20 条超长工具结果，估算远超预算
	var msgs []llm.Message
	msgs = append(msgs, llm.Message{Role: "system", Content: "系统提示"})
	long := strings.Repeat("工具输出内容", 5000)
	for i := 0; i < 20; i++ {
		msgs = append(msgs, llm.Message{Role: "tool", Content: long})
	}
	before := estTokens(msgs)
	var got []string
	out := o.compactMessages(msgs, func(t, p string) {
		got = append(got, p)
	})
	after := estTokens(out)
	if after >= before {
		t.Fatalf("压缩后 token 应下降：%d -> %d", before, after)
	}
	if len(out) != len(msgs) {
		t.Fatalf("压缩不应改变消息条数，got %d", len(out))
	}
	// 系统提示与最近消息保持完整
	if out[0].Content != "系统提示" {
		t.Fatal("系统提示不应被压缩")
	}
	last := out[len(out)-1]
	if last.Content != long {
		t.Fatal("最近消息应保持完整")
	}
	// 较早消息被截断
	if !strings.Contains(out[1].Content, "已压缩") {
		t.Fatalf("较早工具结果应被压缩，got %q", out[1].Content[:40])
	}
	if len(got) != 1 || !strings.Contains(got[0], "context") {
		t.Fatalf("应推送一条 context 活动，got %v", got)
	}
}

func TestCompactMessagesKeepsToolCallPairing(t *testing.T) {
	o := &Orchestrator{}
	long := strings.Repeat("x", 40000)
	call := llm.ToolCall{ID: "c1"}
	call.Function.Name = "fs_read"
	call.Function.Arguments = `{"path":"/a"}`
	msgs := []llm.Message{
		{Role: "system", Content: "s"},
		{Role: "assistant", Content: "调用工具", ToolCalls: []llm.ToolCall{call}},
		{Role: "tool", ToolCallID: "c1", Content: long},
		{Role: "user", Content: "继续"},
	}
	out := o.compactMessages(msgs, nil)
	if len(out) != len(msgs) {
		t.Fatalf("不应删除消息（避免 tool_call 配对失效），got %d", len(out))
	}
	if out[1].ToolCalls[0].ID != "c1" {
		t.Fatal("工具调用应保留")
	}
	if out[2].ToolCallID != "c1" {
		t.Fatal("工具结果应与调用配对保留")
	}
}

// ---- 假 LLM 客户端（Orchestrator 依赖 orchClient 接口，可注入假实现） ----

// fakeRunner 按请求系统提示词区分 Planner/Worker/Critic 并返回预设响应。
type fakeRunner struct {
	plan          string   // Planner 返回的计划 JSON
	steps         []string // Worker 按执行顺序（步骤 0..n）返回的产出
	critic        string   // Critic 返回的评审 JSON
	calls         int      // 全部 LLM 调用次数
	workerCalls   int      // Worker 调用次数
	lastWorkerSys string   // 最近一次 Worker 请求的系统提示词
	stop          atomic.Bool
	// onCall 在每次 LLM 调用返回前触发（与 Run 同 goroutine），
	// 用于在指定步骤的生成途中模拟用户点「暂停」。
	onCall func(calls int, sys string)
}

func (f *fakeRunner) RunWithUsage(_ *llm.Router, _ string, req llm.ChatRequest, onDelta func(string)) (string, []llm.ToolCall, llm.Usage, error) {
	sys := ""
	if len(req.Messages) > 0 {
		sys = req.Messages[0].Content
	}
	if f.onCall != nil {
		f.onCall(f.calls, sys)
	}
	f.calls++
	var out string
	switch {
	case strings.Contains(sys, "规划器"):
		out = f.plan
	case strings.Contains(sys, "评审员"):
		out = f.critic
	case strings.Contains(sys, "执行者"):
		if f.workerCalls < len(f.steps) {
			out = f.steps[f.workerCalls]
		}
		f.lastWorkerSys = sys
		f.workerCalls++
	}
	if onDelta != nil && out != "" {
		onDelta(out)
	}
	return out, nil, llm.Usage{PromptTokens: 10, CompletionTokens: 5}, nil
}

func (f *fakeRunner) Stopped() bool      { return f.stop.Load() }
func (f *fakeRunner) Config() llm.Config { return llm.Config{} }

// newTestOrch 用假客户端构造编排器（无知识库/工具，纯文本链路）。
func newTestOrch(f *fakeRunner) *Orchestrator {
	return &Orchestrator{client: f, router: llm.NewRouter(llm.NewClient(llm.Config{}))}
}

const pauseTestPlan = `{"goal":"测试任务","steps":[{"title":"调研","detail":"查资料"},{"title":"成稿","detail":"写出来"}]}`

// TestRunPauseResume：暂停后 Run 挂起、Resume 后继续完成；
// 暂停点在步骤边界——当前步骤（第 2 步）不被打断，先 step_done 再 paused。
func TestRunPauseResume(t *testing.T) {
	f := &fakeRunner{
		plan:   pauseTestPlan,
		steps:  []string{"调研产出", "成稿产出", "汇总产出"},
		critic: `{"pass":true}`,
	}
	o := newTestOrch(f)
	// 用户在第 2 步生成途中点「暂停」
	f.onCall = func(_ int, sys string) {
		if strings.Contains(sys, "执行者") && strings.Contains(sys, "第2步") {
			o.Pause()
		}
	}

	pausedCh := make(chan pausedInfo, 4)
	errCh := make(chan error, 1)
	doneCh := make(chan *OrchResult, 1)
	var evMu sync.Mutex
	var evLog []string
	onEvent := func(evType, payload string) {
		evMu.Lock()
		evLog = append(evLog, evType+" "+payload)
		evMu.Unlock()
		if evType == EvPaused {
			var info pausedInfo
			_ = json.Unmarshal([]byte(payload), &info)
			pausedCh <- info
		}
	}
	go func() {
		res, err := o.Run("测试任务", nil, onEvent)
		if err != nil {
			errCh <- err
			return
		}
		doneCh <- res
	}()

	// 等待到达暂停点
	select {
	case info := <-pausedCh:
		if info.Completed != 2 || info.Total != 3 {
			t.Fatalf("暂停摘要不符：已完成 %d / 总数 %d，应为 2/3", info.Completed, info.Total)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("未在预期暂停点收到 paused 事件")
	}
	if !o.IsPaused() {
		t.Fatal("到达暂停点后应处于暂停态")
	}

	// 暂停点在步骤边界：paused 之前第 2 步（index=1）应已 step_done
	evMu.Lock()
	pausedAt := -1
	for i, e := range evLog {
		if strings.HasPrefix(e, EvPaused) {
			pausedAt = i
		}
	}
	stepDoneBefore := false
	for i := 0; i < pausedAt; i++ {
		if strings.HasPrefix(evLog[i], EvStepDone) && strings.Contains(evLog[i], `"index":1`) {
			stepDoneBefore = true
		}
	}
	evMu.Unlock()
	if !stepDoneBefore {
		t.Fatal("暂停应发生在步骤边界：第 2 步应先完整落定（step_done）再 paused")
	}

	// Run 应挂起：500ms 内不得完成也不得报错
	select {
	case <-doneCh:
		t.Fatal("暂停后 Run 不应继续执行")
	case err := <-errCh:
		t.Fatalf("暂停后 Run 不应返回错误: %v", err)
	case <-time.After(500 * time.Millisecond):
	}

	// Resume 后继续完成
	if !o.Resume() {
		t.Fatal("Resume 应返回 true")
	}
	select {
	case res := <-doneCh:
		if len(res.Steps) != 3 {
			t.Fatalf("应有 3 个步骤（2 规划 + 汇总），got %d", len(res.Steps))
		}
		if res.Answer != "汇总产出" {
			t.Fatalf("汇总产出不符，got %q", res.Answer)
		}
	case err := <-errCh:
		t.Fatalf("Resume 后不应报错: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("Resume 后 Run 未完成")
	}
	if o.IsPaused() {
		t.Fatal("Resume 后不应处于暂停态")
	}
}

// TestStopExitsPauseWait：暂停等待中收到停止信号应退出并复位暂停态。
func TestStopExitsPauseWait(t *testing.T) {
	f := &fakeRunner{
		plan:   pauseTestPlan,
		steps:  []string{"调研产出", "成稿产出", "汇总产出"},
		critic: `{"pass":true}`,
	}
	o := newTestOrch(f)
	f.onCall = func(_ int, sys string) {
		if strings.Contains(sys, "执行者") && strings.Contains(sys, "第2步") {
			o.Pause()
		}
	}
	pausedCh := make(chan struct{}, 1)
	errCh := make(chan error, 1)
	onEvent := func(evType, _ string) {
		if evType == EvPaused {
			pausedCh <- struct{}{}
		}
	}
	go func() {
		_, err := o.Run("测试任务", nil, onEvent)
		errCh <- err
	}()

	select {
	case <-pausedCh:
	case <-time.After(3 * time.Second):
		t.Fatal("未收到 paused 事件")
	}
	// 暂停后直接停止：应能从暂停等待中退出
	f.stop.Store(true)
	select {
	case err := <-errCh:
		if !errors.Is(err, ErrStopped) {
			t.Fatalf("应返回 ErrStopped，got %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("停止后未能从暂停等待中退出")
	}
	if o.IsPaused() {
		t.Fatal("停止退出后暂停状态应复位")
	}
}

// TestRunClearsStalePauseState：新一轮 Run 自动清除上一轮遗留的暂停态；
// Run 结束后 Resume 不阻塞。
func TestRunClearsStalePauseState(t *testing.T) {
	f := &fakeRunner{
		plan:   `{"goal":"g","steps":[{"title":"a","detail":"da"}]}`,
		steps:  []string{"a产出", "汇总产出"},
		critic: `{"pass":true}`,
	}
	o := newTestOrch(f)
	o.Pause() // 模拟上一轮遗留的暂停态
	pausedSeen := false
	res, err := o.Run("测试任务", nil, func(evType, _ string) {
		if evType == EvPaused {
			pausedSeen = true
		}
	})
	if err != nil {
		t.Fatalf("Run 不应报错: %v", err)
	}
	if pausedSeen {
		t.Fatal("新一轮开始应清除上一轮暂停状态，不应触发暂停")
	}
	if res == nil || res.Answer == "" {
		t.Fatal("Run 应正常完成")
	}
	if o.Resume() {
		t.Fatal("Run 结束（未暂停）时 Resume 应返回 false 且不阻塞")
	}
}

// TestRunStepRerunsOnlyTargetStep：重跑模式跳过 Planner/Critic，只执行目标步骤。
func TestRunStepRerunsOnlyTargetStep(t *testing.T) {
	f := &fakeRunner{steps: []string{"成稿重跑产出"}}
	o := newTestOrch(f)
	planRaw := []byte(`{"goal":"写方案","steps":[{"title":"调研","detail":"查资料"},{"title":"成稿","detail":"写出来"}]}`)

	var evTypes []string
	res, err := o.RunStep("写方案", planRaw, 1, []string{"调研已有产出"}, nil, func(evType, _ string) {
		evTypes = append(evTypes, evType)
	})
	if err != nil {
		t.Fatalf("RunStep 不应报错: %v", err)
	}
	if f.calls != 1 {
		t.Fatalf("重跑只应调用 1 次 LLM（Worker），got %d", f.calls)
	}
	if f.workerCalls != 1 {
		t.Fatalf("应只执行目标步骤的 Worker，got %d 次", f.workerCalls)
	}
	if res.Answer != "成稿重跑产出" {
		t.Fatalf("Answer 应为该步骤输出，got %q", res.Answer)
	}
	if len(res.Steps) != 1 || res.Steps[0].Title != "成稿" {
		t.Fatalf("Steps 应仅含目标步骤，got %+v", res.Steps)
	}
	if !strings.Contains(f.lastWorkerSys, "前置步骤产出") || !strings.Contains(f.lastWorkerSys, "调研已有产出") {
		t.Fatal("前置步骤产出应注入 Worker 上下文")
	}
	// 事件流：应包含 step_start/step_done/activity，不含 plan/critic/done
	for _, ty := range evTypes {
		if ty == EvPlan || ty == EvCritic || ty == EvDone {
			t.Fatalf("重跑模式不应产生 %s 事件，got %v", ty, evTypes)
		}
	}
	var hasStart, hasDone bool
	for _, ty := range evTypes {
		if ty == EvStepStart {
			hasStart = true
		}
		if ty == EvStepDone {
			hasDone = true
		}
	}
	if !hasStart || !hasDone {
		t.Fatalf("重跑应推送 step_start 与 step_done 事件，got %v", evTypes)
	}

	// 越界索引
	if _, err := o.RunStep("写方案", planRaw, 5, nil, nil, nil); err == nil {
		t.Fatal("越界步骤索引应报错")
	}
	// 非法计划 JSON
	if _, err := o.RunStep("写方案", []byte("not-json"), 0, nil, nil, nil); err == nil {
		t.Fatal("非法计划 JSON 应报错")
	}
}

// TestWorkerInjectsOriginalTask：任务文本含附件内容时，Worker 提示词必须带上
// 【原始任务】——否则执行时模型不知道用户上传了文件。
func TestWorkerInjectsOriginalTask(t *testing.T) {
	f := &fakeRunner{
		plan:   `{"goal":"基于附件写周报","steps":[{"title":"撰写周报","detail":"整合附件内容成稿"}]}`,
		steps:  []string{"周报内容", "汇总产出"},
		critic: `{"pass":true}`,
	}
	o := newTestOrch(f)
	task := "基于附件写周报\n\n【附件 · 本周记录.txt】\n周一完成了登录模块，周三修了三个线上缺陷。"
	if _, err := o.Run(task, nil, nil); err != nil {
		t.Fatalf("Run 不应报错: %v", err)
	}
	if !strings.Contains(f.lastWorkerSys, "【原始任务】") || !strings.Contains(f.lastWorkerSys, "周三修了三个线上缺陷") {
		t.Fatal("Worker 提示词应注入含附件内容的原始任务")
	}
	// 超长任务应被裁剪，不应全量塞进每一步
	long := strings.Repeat("长", maxTaskInject+100)
	f2 := &fakeRunner{plan: f.plan, steps: f.steps, critic: f.critic}
	o2 := newTestOrch(f2)
	if _, err := o2.Run("任务 "+long, nil, nil); err != nil {
		t.Fatalf("Run 不应报错: %v", err)
	}
	if !strings.Contains(f2.lastWorkerSys, "…") {
		t.Fatal("超长原始任务应被裁剪")
	}
	if len([]rune(f2.lastWorkerSys)) > maxTaskInject+800 {
		t.Fatalf("注入长度应受控，got %d", len([]rune(f2.lastWorkerSys)))
	}
}
