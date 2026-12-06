package agentcore

import (
	"errors"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"tianling/agent/internal/llm"
)

func TestTopoWavesChain(t *testing.T) {
	steps := []PlanStep{
		{Title: "a"},
		{Title: "b", Deps: []int{0}},
		{Title: "c", Deps: []int{1}},
	}
	waves, err := topoWaves(steps)
	if err != nil {
		t.Fatalf("链式依赖不应报错: %v", err)
	}
	want := [][]int{{0}, {1}, {2}}
	if !reflect.DeepEqual(waves, want) {
		t.Fatalf("waves = %v, want %v", waves, want)
	}
}

func TestTopoWavesIndependent(t *testing.T) {
	steps := []PlanStep{{Title: "a"}, {Title: "b"}, {Title: "c"}}
	waves, err := topoWaves(steps)
	if err != nil {
		t.Fatalf("无依赖不应报错: %v", err)
	}
	want := [][]int{{0, 1, 2}}
	if !reflect.DeepEqual(waves, want) {
		t.Fatalf("独立步骤应同批并行，waves = %v, want %v", waves, want)
	}
}

func TestTopoWavesMixed(t *testing.T) {
	steps := []PlanStep{
		{Title: "a"},
		{Title: "b"},
		{Title: "c", Deps: []int{0, 1}},
		{Title: "d", Deps: []int{1}},
	}
	waves, err := topoWaves(steps)
	if err != nil {
		t.Fatalf("混合依赖不应报错: %v", err)
	}
	want := [][]int{{0, 1}, {2, 3}}
	if !reflect.DeepEqual(waves, want) {
		t.Fatalf("waves = %v, want %v", waves, want)
	}
}

func TestTopoWavesCycle(t *testing.T) {
	steps := []PlanStep{
		{Title: "a", Deps: []int{1}},
		{Title: "b", Deps: []int{0}},
	}
	if _, err := topoWaves(steps); err == nil {
		t.Fatal("环依赖应返回错误")
	}
	// 自依赖会被忽略，不构成环
	if _, err := topoWaves([]PlanStep{{Title: "a", Deps: []int{0}}}); err != nil {
		t.Fatalf("自依赖应被忽略，got %v", err)
	}
}

// ---- 集成测试用的假客户端（线程安全，可按步骤下标返回产出/注入失败） ----

type dagFakeRunner struct {
	mu      sync.Mutex
	plan    string
	critic  string
	outputs map[int]string
	failIdx int // 让该步骤返回错误；-1 表示不失败
	prompts map[int]string
	order   []int
	stop    atomic.Bool
}

var workerStepRe = regexp.MustCompile(`第(\d+)步`)

func (f *dagFakeRunner) RunWithUsage(_ *llm.Router, _ string, req llm.ChatRequest, onDelta func(string)) (string, []llm.ToolCall, llm.Usage, error) {
	sys := ""
	if len(req.Messages) > 0 {
		sys = req.Messages[0].Content
	}
	var out string
	var err error
	f.mu.Lock()
	switch {
	case strings.Contains(sys, "规划器"):
		out = f.plan
	case strings.Contains(sys, "评审员"):
		out = f.critic
	case strings.Contains(sys, "执行者"):
		idx := -1
		if m := workerStepRe.FindStringSubmatch(sys); m != nil {
			if n, cerr := strconv.Atoi(m[1]); cerr == nil {
				idx = n - 1
			}
		}
		f.order = append(f.order, idx)
		if f.prompts == nil {
			f.prompts = map[int]string{}
		}
		f.prompts[idx] = sys
		if idx == f.failIdx {
			err = errors.New("模拟执行失败")
		} else {
			out = f.outputs[idx]
		}
	}
	f.mu.Unlock()
	if onDelta != nil && out != "" {
		onDelta(out)
	}
	return out, nil, llm.Usage{PromptTokens: 2, CompletionTokens: 1}, err
}

func (f *dagFakeRunner) Stopped() bool      { return f.stop.Load() }
func (f *dagFakeRunner) Config() llm.Config { return llm.Config{} }

func newDAGOrch(f *dagFakeRunner) *Orchestrator {
	return &Orchestrator{client: f, router: llm.NewRouter(llm.NewClient(llm.Config{}))}
}

type eventRecorder struct {
	mu  sync.Mutex
	log []string
}

func (r *eventRecorder) on(evType, payload string) {
	r.mu.Lock()
	r.log = append(r.log, evType+" "+payload)
	r.mu.Unlock()
}

func (r *eventRecorder) has(prefix, substr string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, e := range r.log {
		if strings.HasPrefix(e, prefix) && strings.Contains(e, substr) {
			return true
		}
	}
	return false
}

func TestRunDAGChainInjectsOnlyDeps(t *testing.T) {
	f := &dagFakeRunner{
		plan:    `{"goal":"写报告","steps":[{"title":"调研","detail":"d0","deps":[]},{"title":"分析","detail":"d1","deps":[0]}]}`,
		critic:  `{"pass":true}`,
		outputs: map[int]string{0: "调研产出", 1: "分析产出", 2: "汇总产出"},
		failIdx: -1,
	}
	o := newDAGOrch(f)
	var rec eventRecorder
	res, err := o.Run("写报告", nil, rec.on)
	if err != nil {
		t.Fatalf("Run 不应报错: %v", err)
	}
	if res.Answer != "汇总产出" {
		t.Fatalf("Answer = %q, want 汇总产出", res.Answer)
	}
	// 链式依赖：执行顺序必须是 0 → 1 → 2（汇总）
	if !reflect.DeepEqual(f.order, []int{0, 1, 2}) {
		t.Fatalf("执行顺序 = %v, want [0 1 2]", f.order)
	}
	// 步骤2（分析）只应看到步骤1（调研）的产出
	if !strings.Contains(f.prompts[1], "调研产出") {
		t.Fatalf("分析步骤应注入调研产出，got %q", f.prompts[1])
	}
	// 汇总步骤应看到全部前置产出
	if !strings.Contains(f.prompts[2], "调研产出") || !strings.Contains(f.prompts[2], "分析产出") {
		t.Fatalf("汇总步骤应注入所有前置产出，got %q", f.prompts[2])
	}
	// 事件：step_done(0) 先于 step_start(1)
	firstDone0, firstStart1 := -1, -1
	rec.mu.Lock()
	for i, e := range rec.log {
		if firstDone0 < 0 && strings.HasPrefix(e, EvStepDone) && strings.Contains(e, `"index":0`) {
			firstDone0 = i
		}
		if firstStart1 < 0 && strings.HasPrefix(e, EvStepStart) && strings.Contains(e, `"index":1`) {
			firstStart1 = i
		}
	}
	rec.mu.Unlock()
	if firstDone0 < 0 || firstStart1 < 0 || firstDone0 > firstStart1 {
		t.Fatalf("步骤1完成应先于步骤2开始（done0=%d start1=%d）", firstDone0, firstStart1)
	}
}

// 全无 deps 时保持旧版按声明顺序串行执行、前置产出注入「前 i 步」。
func TestRunNoDepsKeepsLegacySequential(t *testing.T) {
	f := &dagFakeRunner{
		plan:    `{"goal":"g","steps":[{"title":"A","detail":"da"},{"title":"B","detail":"db"}]}`,
		critic:  `{"pass":true}`,
		outputs: map[int]string{0: "产出A", 1: "产出B", 2: "汇总产出"},
		failIdx: -1,
	}
	o := newDAGOrch(f)
	var rec eventRecorder
	res, err := o.Run("g", nil, rec.on)
	if err != nil {
		t.Fatalf("Run 不应报错: %v", err)
	}
	if res.Answer != "汇总产出" {
		t.Fatalf("Answer = %q, want 汇总产出", res.Answer)
	}
	if !reflect.DeepEqual(f.order, []int{0, 1, 2}) {
		t.Fatalf("无 deps 时应按声明顺序串行，order = %v", f.order)
	}
	// 旧语义：第2步看到第1步产出，汇总看到全部
	if !strings.Contains(f.prompts[1], "产出A") {
		t.Fatalf("旧版计划应注入前序产出，got %q", f.prompts[1])
	}
	if !strings.Contains(f.prompts[2], "产出A") || !strings.Contains(f.prompts[2], "产出B") {
		t.Fatalf("汇总步骤应注入全部前置产出，got %q", f.prompts[2])
	}
}

func TestRunDAGDependencyFailureSkipsDependents(t *testing.T) {
	f := &dagFakeRunner{
		plan:    `{"goal":"g","steps":[{"title":"A","detail":"da","deps":[]},{"title":"B","detail":"db","deps":[]},{"title":"C","detail":"dc","deps":[0]}]}`,
		critic:  `{"pass":true}`,
		outputs: map[int]string{0: "产出A", 1: "产出B", 2: "产出C", 3: "汇总产出"},
		failIdx: 0,
	}
	o := newDAGOrch(f)
	var rec eventRecorder
	res, err := o.Run("g", nil, rec.on)
	if err != nil {
		t.Fatalf("前置失败不应中断整个编排: %v", err)
	}
	// C 与汇总步骤依赖失败步骤，不应执行
	sort.Ints(f.order)
	if !reflect.DeepEqual(f.order, []int{0, 1}) {
		t.Fatalf("仅 A、B 应执行，order = %v", f.order)
	}
	if !rec.has(EvError, `"index":2`) || !rec.has(EvError, "前置步骤 1 失败") {
		t.Fatalf("应推送 C 跳过并说明前置失败")
	}
	if !rec.has(EvError, `"index":3`) {
		t.Fatalf("汇总步骤也应因前置失败被跳过")
	}
	// 无关步骤 B 的产出应进入兜底答案
	if !strings.Contains(res.Answer, "产出B") {
		t.Fatalf("兜底答案应包含无关步骤产出，got %q", res.Answer)
	}
}

func TestRunStepInjectsOnlyDepsOutputs(t *testing.T) {
	f := &dagFakeRunner{
		outputs: map[int]string{2: "重跑C产出"},
		failIdx: -1,
	}
	o := newDAGOrch(f)
	planRaw := []byte(`{"goal":"g","steps":[{"title":"A","detail":"da","deps":[]},{"title":"B","detail":"db","deps":[]},{"title":"C","detail":"dc","deps":[1]}]}`)
	// 前端传完整 outputs 数组，RunStep 按 deps 过滤出步骤 B 的产出
	res, err := o.RunStep("g", planRaw, 2, []string{"A已有产出", "B已有产出"}, nil, nil)
	if err != nil {
		t.Fatalf("RunStep 不应报错: %v", err)
	}
	if res.Answer != "重跑C产出" {
		t.Fatalf("Answer = %q, want 重跑C产出", res.Answer)
	}
	if !strings.Contains(f.prompts[2], "B已有产出") {
		t.Fatalf("应注入依赖步骤 B 的产出，got %q", f.prompts[2])
	}
	if strings.Contains(f.prompts[2], "A已有产出") {
		t.Fatalf("不应注入无关步骤 A 的产出，got %q", f.prompts[2])
	}
}

func TestRunDAGCycleFallsBackSequentially(t *testing.T) {
	f := &dagFakeRunner{
		plan:    `{"goal":"g","steps":[{"title":"A","detail":"da","deps":[1]},{"title":"B","detail":"db","deps":[0]}]}`,
		critic:  `{"pass":true}`,
		outputs: map[int]string{0: "产出A", 1: "产出B", 2: "汇总产出"},
		failIdx: -1,
	}
	o := newDAGOrch(f)
	var rec eventRecorder
	res, err := o.Run("g", nil, rec.on)
	if err != nil {
		t.Fatalf("环依赖应降级执行而非死锁: %v", err)
	}
	if res.Answer != "汇总产出" {
		t.Fatalf("Answer = %q, want 汇总产出", res.Answer)
	}
	if !reflect.DeepEqual(f.order, []int{0, 1, 2}) {
		t.Fatalf("降级后应按声明顺序执行，order = %v", f.order)
	}
	if !rec.has(EvActivity, "依赖存在环") {
		t.Fatalf("应追加一条环依赖 error 活动")
	}
}
