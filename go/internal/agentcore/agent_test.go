package agentcore

import (
	"errors"
	"strings"
	"testing"

	"tianling/agent/internal/llm"
	"tianling/agent/internal/rag"
	"tianling/agent/internal/tool"
)

func TestPluginDevSystemPromptContainsSpec(t *testing.T) {
	got := pluginDevSystemPrompt()
	for _, want := range []string{
		"插件开发助手",
		"【插件能力边界】",
		"manifest 结构",
		"permissions",
		"contributes",
		"navPages",
		"composerActions",
		"messageActions",
		"window.tianlingPlugin",
		"chat.send",
		"fs:read",
		"fs:write",
		"net",
		"tasks",
		"allowedHosts",
		"net.fetch",
		"tasks.create",
		"【后台任务】",
		"【action 类型】",
		"【输出要求】",
		"user. 开头",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("插件开发提示词应包含 %q，got %q", want, got[:min(120, len(got))])
		}
	}
}

func TestSystemPromptForModePlugin(t *testing.T) {
	hits := []rag.Hit{{Doc: "kb.md", Chunk: rag.Chunk{Text: "知识库片段"}}}
	packs := []SkillPack{{Name: "周报", Description: "整理周报", Prompt: "输出四节"}}
	memories := []string{"用户偏好简洁"}
	a := New(llm.NewClient(llm.Config{}), nil, nil, nil)

	got := a.systemPromptForMode(modePlugin, hits, packs, memories)
	if got != pluginDevSystemPrompt() {
		t.Fatal("插件开发模式应使用专用提示词")
	}
	// 插件开发场景忽略知识库、技能包与长期记忆，也绝不能残留默认办公助手文案
	for _, unwanted := range []string{FullName, "【参考上下文】", "【可用技能包】", "【用户长期记忆】", "知识库片段"} {
		if strings.Contains(got, unwanted) {
			t.Fatalf("插件开发提示词不应包含 %q", unwanted)
		}
	}

	// 非插件模式行为不变
	normal := a.systemPromptForMode("", hits, packs, memories)
	if normal != a.systemPrompt(hits, packs, memories) {
		t.Fatal("空 mode 应保持默认办公助手提示词")
	}
	if !strings.Contains(normal, FullName) {
		t.Fatal("默认模式应包含办公助手文案")
	}
	// 浏览器端默认为浏览器身份；桌面端（SetHostAvailable）应为桌面身份
	if !strings.Contains(normal, "浏览器本地") {
		t.Fatal("浏览器端提示词应说明运行在浏览器本地")
	}
	a.SetHostAvailable(true)
	// 桌面端但本机能力未开启：提示可引导开启，且不自称浏览器
	desktopOff := a.systemPrompt(hits, packs, memories)
	if strings.Contains(desktopOff, "浏览器本地") {
		t.Fatal("桌面端提示词不应再自称运行在浏览器")
	}
	if !strings.Contains(desktopOff, "本机能力当前未开启") {
		t.Fatal("本机能力未开启时应提示引导用户开启")
	}
	// 本机能力开启后：明确告知可直接调用工具
	a.tools = tool.NewRegistry(tool.Options{Host: fakeHostCaller{}})
	desktopOn := a.systemPrompt(hits, packs, memories)
	if !strings.Contains(desktopOn, "桌面客户端") || !strings.Contains(desktopOn, "调用工具") {
		t.Fatal("本机能力开启后提示词应说明可调用本机工具")
	}
}

// fakeHostCaller 测试用本机能力桥。
type fakeHostCaller struct{}

func (fakeHostCaller) Call(op string, args map[string]any) (string, error) { return "{}", nil }

// fakeAgentClient 记录请求并按预设脚本返回响应，用于验证普通对话的工具循环。
type fakeAgentClient struct {
	config    llm.Config
	responses []fakeAgentResp
	calls     int
	reqs      []llm.ChatRequest
	// firstErr 非空时第一次调用直接失败（用于验证摘要失败后的降级）
	firstErr error
}

type fakeAgentResp struct {
	text  string
	calls []llm.ToolCall
}

func (f *fakeAgentClient) Config() llm.Config { return f.config }

func (f *fakeAgentClient) StreamChat(provider llm.Provider, req llm.ChatRequest, onDelta func(string)) (string, llm.Usage, error) {
	out, _, usage, err := f.StreamChatTools(provider, req, onDelta)
	return out, usage, err
}

func (f *fakeAgentClient) StreamChatTools(_ llm.Provider, req llm.ChatRequest, onDelta func(string)) (string, []llm.ToolCall, llm.Usage, error) {
	f.reqs = append(f.reqs, req)
	idx := f.calls
	f.calls++
	if idx == 0 && f.firstErr != nil {
		return "", nil, llm.Usage{}, f.firstErr
	}
	if idx >= len(f.responses) {
		return "", nil, llm.Usage{}, nil
	}
	r := f.responses[idx]
	if onDelta != nil && r.text != "" {
		onDelta(r.text)
	}
	return r.text, r.calls, llm.Usage{PromptTokens: 1, CompletionTokens: 1}, nil
}

// recordingHost 记录本机能力调用操作。
type recordingHost struct{ ops []string }

func (h *recordingHost) Call(op string, args map[string]any) (string, error) {
	h.ops = append(h.ops, op)
	return "本机命令输出：系统运行正常", nil
}

func hasToolDef(defs []llm.ToolDef, name string) bool {
	for _, d := range defs {
		if d.Function.Name == name {
			return true
		}
	}
	return false
}

// TestHandleChatToolLoopDesktop：桌面端普通对话应注入本机工具定义，模型请求工具时
// 执行本机能力并把结果回传给模型，最终返回模型收尾回答。
func TestHandleChatToolLoopDesktop(t *testing.T) {
	host := &recordingHost{}
	tools := tool.NewRegistry(tool.Options{Host: host})
	var call llm.ToolCall
	call.ID = "c1"
	call.Type = "function"
	call.Function.Name = "shell_exec"
	call.Function.Arguments = `{"command":"systeminfo"}`
	fc := &fakeAgentClient{
		config: llm.DefaultConfig(),
		responses: []fakeAgentResp{
			{text: "正在查看系统状态…", calls: []llm.ToolCall{call}},
			{text: "系统运行正常，没有异常进程。"},
		},
	}
	a := New(nil, nil, nil, nil)
	a.client = fc
	a.SetTools(tools)
	a.SetHostAvailable(true)

	var streamed []string
	res, err := a.HandleChat("查看系统状态", nil, "cloud", "test-model", nil, nil, nil, func(s string) {
		streamed = append(streamed, s)
	}, "", false)
	if err != nil {
		t.Fatalf("HandleChat 失败：%v", err)
	}
	if res.Answer != "系统运行正常，没有异常进程。" {
		t.Fatalf("最终回答应为模型收尾文本，got %q", res.Answer)
	}
	if len(host.ops) != 1 || host.ops[0] != "command" {
		t.Fatalf("应执行一次本机命令，got %v", host.ops)
	}
	if fc.calls != 2 {
		t.Fatalf("工具循环应调用模型 2 次，got %d", fc.calls)
	}
	if !hasToolDef(fc.reqs[0].Tools, "shell_exec") {
		t.Fatal("桌面端对话请求应包含 shell_exec 工具定义")
	}
	// 第二次请求应带上助手的工具调用消息与工具结果消息
	var hasToolResult bool
	for _, m := range fc.reqs[1].Messages {
		if m.Role == "tool" && m.ToolCallID == "c1" && strings.Contains(m.Content, "系统运行正常") {
			hasToolResult = true
		}
	}
	if !hasToolResult {
		t.Fatalf("第二次请求应包含工具结果消息，got %+v", fc.reqs[1].Messages)
	}
	if !strings.Contains(fc.reqs[0].Messages[0].Content, "桌面客户端") {
		t.Fatal("桌面端系统提示词应说明运行在桌面客户端")
	}
	if len(streamed) == 0 {
		t.Fatal("应流式输出内容")
	}
}

// TestAppendToolImages：工具图片追加在工具结果之后，只保留最近几张，且不影响用户自己的图片。
func TestAppendToolImages(t *testing.T) {
	msgs := []llm.Message{{Role: "user", Content: "看这张图", Images: []string{"data:image/png;base64,USER"}}}
	if got := appendToolImages(msgs, nil); len(got) != 1 {
		t.Fatal("没有图片时不应追加消息")
	}
	for i := 0; i < maxToolImagesKept+1; i++ {
		msgs = append(msgs, llm.Message{Role: "tool", ToolCallID: "c", Content: "ok"})
		msgs = appendToolImages(msgs, []string{"data:image/png;base64,IMG"})
	}
	kept := 0
	omitted := false
	for _, m := range msgs {
		if m.Role == "user" && strings.HasPrefix(m.Content, toolImageNote) {
			kept += len(m.Images)
		}
		if strings.Contains(m.Content, "已省略") {
			omitted = true
		}
	}
	if kept != maxToolImagesKept {
		t.Fatalf("应保留最近 %d 张工具图片，got %d", maxToolImagesKept, kept)
	}
	if !omitted {
		t.Fatal("更早的工具截图应替换为占位说明")
	}
	if len(msgs[0].Images) != 1 {
		t.Fatal("用户自己上传的图片不应被裁剪")
	}
	// 单轮超过上限时只保留最新的几张
	round := appendToolImages(nil, []string{"a", "b", "c", "d", "e"})
	last := round[len(round)-1]
	if len(last.Images) != maxToolImagesKept || last.Images[len(last.Images)-1] != "e" {
		t.Fatalf("单轮超限应只保留最新的 %d 张，got %v", maxToolImagesKept, last.Images)
	}
}

// TestHandleChatNoTools：noTools=true 的内部调用（意图判定/记忆提取）不应注入工具，
// 即使模型返回工具调用也不执行。
func TestHandleChatNoTools(t *testing.T) {
	host := &recordingHost{}
	tools := tool.NewRegistry(tool.Options{Host: host})
	var call llm.ToolCall
	call.ID = "c1"
	call.Function.Name = "shell_exec"
	call.Function.Arguments = `{"command":"echo hi"}`
	fc := &fakeAgentClient{
		config: llm.DefaultConfig(),
		responses: []fakeAgentResp{
			{text: "DIRECT", calls: []llm.ToolCall{call}},
		},
	}
	a := New(nil, nil, nil, nil)
	a.client = fc
	a.SetTools(tools)
	a.SetHostAvailable(true)

	res, err := a.HandleChat("判断是否需要编排", nil, "cloud", "test-model", nil, nil, nil, nil, "", true)
	if err != nil {
		t.Fatalf("HandleChat 失败：%v", err)
	}
	if res.Answer != "DIRECT" {
		t.Fatalf("回答应为 DIRECT，got %q", res.Answer)
	}
	if len(fc.reqs[0].Tools) != 0 {
		t.Fatalf("noTools 时不应注入工具定义，got %d", len(fc.reqs[0].Tools))
	}
	if len(host.ops) != 0 {
		t.Fatalf("noTools 时不应执行工具，got %v", host.ops)
	}
	if fc.calls != 1 {
		t.Fatalf("noTools 时只应调用模型 1 次，got %d", fc.calls)
	}
}

func TestBuildMessagesPluginMode(t *testing.T) {
	history := []llm.Message{
		{Role: "user", Content: "帮我做个番茄钟"},
		{Role: "assistant", Content: "好的"},
	}
	msgs := buildMessages(pluginDevSystemPrompt(), history, "再加个提示音", []string{"data:image/png;base64,x"})
	if len(msgs) != len(history)+2 {
		t.Fatalf("消息数应为历史+2，got %d", len(msgs))
	}
	if msgs[0].Role != "system" {
		t.Fatalf("首条消息应为 system，got %q", msgs[0].Role)
	}
	if msgs[0].Content != pluginDevSystemPrompt() {
		t.Fatal("首条 system 应为插件开发专用提示词")
	}
	if strings.Contains(msgs[0].Content, FullName) {
		t.Fatal("插件开发模式不应包含默认办公助手文案")
	}
	if msgs[1].Content != history[0].Content || msgs[2].Content != history[1].Content {
		t.Fatal("历史对话应保持不变")
	}
	last := msgs[len(msgs)-1]
	if last.Role != "user" || last.Content != "再加个提示音" || len(last.Images) != 1 {
		t.Fatalf("末条应为携带图片的当前输入，got %+v", last)
	}
}

// TestSystemPromptWorkDir：设置会话工作目录后系统提示词应说明默认目录；未设置时不出现。
func TestSystemPromptWorkDir(t *testing.T) {
	a := New(llm.NewClient(llm.Config{}), nil, nil, nil)
	if strings.Contains(a.systemPrompt(nil, nil, nil), "工作目录") {
		t.Fatal("未设置工作目录时提示词不应提到工作目录")
	}
	a.SetWorkDir(`F:\proj`)
	got := a.systemPrompt(nil, nil, nil)
	if !strings.Contains(got, `【当前会话工作目录】F:\proj`) {
		t.Fatalf("提示词应包含工作目录，got %q", got)
	}
	a.SetWorkDir("  ")
	if a.WorkDir() != "" || strings.Contains(a.systemPrompt(nil, nil, nil), "工作目录") {
		t.Fatal("空白工作目录应视为未设置")
	}
}

// longHistory 构造一段远超上下文预算的会话历史。
func longHistory(n int) []llm.Message {
	history := make([]llm.Message, 0, n)
	for i := 0; i < n; i++ {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		history = append(history, llm.Message{Role: role, Content: strings.Repeat("历史内容", 3000)})
	}
	return history
}

// TestHandleChatCompactsOverloadedHistory：历史超出预算时先调用模型生成摘要，
// 压缩后的请求 = 系统提示 + 摘要 + 最近若干条消息 + 当前输入，并向前端回报压缩记录。
func TestHandleChatCompactsOverloadedHistory(t *testing.T) {
	const n = 16
	fc := &fakeAgentClient{
		config: llm.DefaultConfig(),
		responses: []fakeAgentResp{
			{text: "用户正在做 X，已完成 Y。"},
			{text: "最终回答"},
		},
	}
	a := New(nil, nil, nil, nil)
	a.client = fc

	res, err := a.HandleChat("继续", longHistory(n), "cloud", "test-model", nil, nil, nil, nil, "", true)
	if err != nil {
		t.Fatalf("HandleChat 失败：%v", err)
	}
	if res.Answer != "最终回答" {
		t.Fatalf("回答应为模型最终文本，got %q", res.Answer)
	}
	if fc.calls != 2 {
		t.Fatalf("应先摘要再对话，共调用模型 2 次，got %d", fc.calls)
	}
	// 第一次请求是摘要请求：不带工具，系统提示为压缩器
	if len(fc.reqs[0].Tools) != 0 {
		t.Fatal("摘要请求不应携带工具定义")
	}
	if !strings.Contains(fc.reqs[0].Messages[0].Content, "压缩器") {
		t.Fatalf("摘要请求应使用压缩提示词，got %q", fc.reqs[0].Messages[0].Content)
	}
	// 第二次请求：系统 + 摘要 + 最近消息（含当前输入）
	msgs := fc.reqs[1].Messages
	if len(msgs) != compactKeepRecent+2 {
		t.Fatalf("压缩后消息数应为 %d，got %d", compactKeepRecent+2, len(msgs))
	}
	if !strings.Contains(msgs[1].Content, summaryPrefix) || !strings.Contains(msgs[1].Content, "用户正在做 X") {
		t.Fatalf("第二条应为带前缀的摘要，got %q", msgs[1].Content)
	}
	if msgs[len(msgs)-1].Content != "继续" {
		t.Fatalf("末条应为当前输入，got %q", msgs[len(msgs)-1].Content)
	}
	if res.Compacted == nil {
		t.Fatal("应回报压缩记录")
	}
	wantFolded := n - compactKeepRecent + 1
	if res.Compacted.Folded != wantFolded {
		t.Fatalf("应折叠 %d 条历史，got %d", wantFolded, res.Compacted.Folded)
	}
	if res.Compacted.After >= res.Compacted.Before {
		t.Fatalf("压缩后 token 应下降：%d -> %d", res.Compacted.Before, res.Compacted.After)
	}
}

// TestHandleChatUnderBudgetNoCompaction：未超预算时不压缩、不额外调用模型。
func TestHandleChatUnderBudgetNoCompaction(t *testing.T) {
	fc := &fakeAgentClient{
		config:    llm.DefaultConfig(),
		responses: []fakeAgentResp{{text: "回答"}},
	}
	a := New(nil, nil, nil, nil)
	a.client = fc

	history := []llm.Message{{Role: "user", Content: "你好"}, {Role: "assistant", Content: "在"}}
	res, err := a.HandleChat("继续", history, "cloud", "test-model", nil, nil, nil, nil, "", true)
	if err != nil {
		t.Fatalf("HandleChat 失败：%v", err)
	}
	if res.Compacted != nil || fc.calls != 1 {
		t.Fatalf("未超预算不应压缩：compacted=%v calls=%d", res.Compacted, fc.calls)
	}
	if len(fc.reqs[0].Messages) != len(history)+2 {
		t.Fatalf("未压缩时历史应原样携带，got %d 条", len(fc.reqs[0].Messages))
	}
}

// TestHandleChatCompactionFallsBackToClipping：摘要调用失败时退化为规则截断，对话照常进行。
func TestHandleChatCompactionFallsBackToClipping(t *testing.T) {
	fc := &fakeAgentClient{
		config:    llm.DefaultConfig(),
		firstErr:  errors.New("摘要服务不可用"),
		responses: []fakeAgentResp{{}, {text: "最终回答"}},
	}
	a := New(nil, nil, nil, nil)
	a.client = fc

	res, err := a.HandleChat("继续", longHistory(16), "cloud", "test-model", nil, nil, nil, nil, "", true)
	if err != nil {
		t.Fatalf("摘要失败不应中断对话：%v", err)
	}
	if res.Answer != "最终回答" {
		t.Fatalf("回答应为模型最终文本，got %q", res.Answer)
	}
	if res.Compacted != nil {
		t.Fatal("摘要失败时不应回报摘要压缩记录")
	}
	msgs := fc.reqs[1].Messages
	if len(msgs) != 18 {
		t.Fatalf("规则截断不丢弃消息，got %d 条", len(msgs))
	}
	if !strings.Contains(msgs[1].Content, "已压缩") {
		t.Fatalf("较早消息应被截断，got %q", msgs[1].Content[:40])
	}
	if msgs[len(msgs)-1].Content != "继续" {
		t.Fatalf("末条应为当前输入，got %q", msgs[len(msgs)-1].Content)
	}
}

// TestCompactChatKeepsToolPairing：工具循环内压缩时，摘要之后不得残留孤立的工具结果。
func TestCompactChatKeepsToolPairing(t *testing.T) {
	long := strings.Repeat("x", 60000)
	call := llm.ToolCall{ID: "c1"}
	call.Function.Name = "pc_read_file"
	msgs := []llm.Message{
		{Role: "system", Content: "s"},
		{Role: "assistant", Content: "", ToolCalls: []llm.ToolCall{call}},
		{Role: "tool", ToolCallID: "c1", Content: long},
		{Role: "user", Content: long},
		{Role: "assistant", Content: "ok"},
		{Role: "user", Content: "a"},
		{Role: "assistant", Content: "b"},
		{Role: "user", Content: "继续"},
	}
	fc := &fakeAgentClient{
		config:    llm.DefaultConfig(),
		responses: []fakeAgentResp{{text: "摘要正文"}},
	}
	a := New(nil, nil, nil, nil)
	a.client = fc

	out, info, _ := a.compactChat(llm.ProviderCloud, "test-model", msgs)
	if info == nil || info.Folded != 2 {
		t.Fatalf("应折叠工具调用与工具结果两条消息，got %+v", info)
	}
	if out[0].Content != "s" || !strings.Contains(out[1].Content, summaryPrefix) {
		t.Fatalf("应保留系统提示并插入摘要，got %+v", out[:2])
	}
	for _, m := range out[2:] {
		if m.Role == "tool" {
			t.Fatalf("摘要之后不应残留孤立的工具结果，got %+v", out)
		}
	}
}
