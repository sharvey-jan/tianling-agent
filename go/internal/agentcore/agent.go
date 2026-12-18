// Package agentcore 智能体运行时：编排 检索增强 → 路由决策 → 流式生成，
// 是天灵端侧智能体的执行核心。
package agentcore

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"

	"tianling/agent/internal/llm"
	"tianling/agent/internal/rag"
	"tianling/agent/internal/tool"
)

// agentClient Agent 对 LLM 客户端的最小依赖抽象（*llm.Client 天然满足），
// 便于单元测试注入假客户端验证工具循环。
type agentClient interface {
	Config() llm.Config
	StreamChat(provider llm.Provider, req llm.ChatRequest, onDelta func(string)) (string, llm.Usage, error)
	StreamChatTools(provider llm.Provider, req llm.ChatRequest, onDelta func(string)) (string, []llm.ToolCall, llm.Usage, error)
}

// Agent 智能体。
type Agent struct {
	client agentClient
	router *llm.Router
	index  *rag.Index
	embed  rag.Embedder
	// tools 工具注册表（本机工具/MCP/内置工具）；普通对话模式同样接入工具循环，
	// 桌面端注册本机工具、浏览器端仅有内置工具。为 nil 时不启用工具。
	tools    *tool.Registry
	hasHost  atomic.Bool // 桌面端（Electron preload 注入 __tlHost）为 true，影响身份提示词
	mcpDirty atomic.Bool // MCP 配置变更后置脏，下次对话前重新连接 MCP 服务
	mcpOnce  atomic.Bool // 本次会话是否已成功加载过 MCP（避免每轮重复连接）
	// workDir 当前会话工作目录（string，原子值）：注入系统提示词，空串表示不指定。
	workDir atomic.Value
}

// New 创建智能体。
func New(client *llm.Client, router *llm.Router, index *rag.Index, embed rag.Embedder) *Agent {
	return &Agent{client: client, router: router, index: index, embed: embed}
}

// SetEmbedder 更新向量生成器（本地模型可用性变化时）。
func (a *Agent) SetEmbedder(e rag.Embedder) { a.embed = e }

// SetTools 注入工具注册表（普通对话与编排共用）。
func (a *Agent) SetTools(t *tool.Registry) { a.tools = t }

// SetHostAvailable 标记桌面端环境（preload 已注入 __tlHost）。
func (a *Agent) SetHostAvailable(v bool) { a.hasHost.Store(v) }

// SetWorkDir 设置当前会话的工作目录（空串表示不指定）。
func (a *Agent) SetWorkDir(dir string) { a.workDir.Store(strings.TrimSpace(dir)) }

// WorkDir 当前会话工作目录（未设置时为空串）。
func (a *Agent) WorkDir() string {
	if v, ok := a.workDir.Load().(string); ok {
		return v
	}
	return ""
}

// MarkMcpDirty MCP 配置变更后调用，下次对话前重新连接 MCP 服务。
func (a *Agent) MarkMcpDirty() { a.mcpDirty.Store(true) }

// ChatResult 一次对话的执行结果。
type ChatResult struct {
	Answer string       `json:"answer"`
	Route  llm.Decision `json:"route"`
	Hits   []rag.Hit    `json:"hits"`
	Usage  llm.Usage    `json:"usage"` // 本次对话的 token 用量（真实 usage，缺失时为估算值）
	// Compacted 本轮发生上下文自动压缩时非空（未触发压缩时省略）。
	Compacted *Compaction `json:"compacted,omitempty"`
}

// Compaction 上下文自动压缩的记录：较早的消息被模型压成一段摘要。
type Compaction struct {
	Before int `json:"before"` // 压缩前估算 token
	After  int `json:"after"`  // 压缩后估算 token
	// Folded 被摘要替换的历史消息条数。前端据此记住摘要，后续轮次只携带摘要与压缩点之后的消息；
	// 工具循环内的压缩不对应会话历史，为 0。
	Folded int `json:"folded"`
	// Summary 摘要消息正文（已带「历史对话摘要」前缀，可直接作为一条消息回传）。
	Summary string `json:"summary"`
}

// HandleChat 处理一轮对话：
// 1) 知识库检索增强 2) 智能路由（route/model 非空时用手动指定值覆盖）3) 流式生成（增量通过 onDelta 回调）。
// packs 为技能市场启用的技能包，memories 为用户长期记忆，都会注入系统提示词。
// mode 为专用代理模式：空为普通办公助手，"plugin" 为插件开发（使用专用提示词并跳过知识库检索，
// 同时忽略技能包与长期记忆，避免干扰插件 JSON 输出；历史对话仍生效）。
// noTools 为 true 时不注入工具定义也不执行工具循环（供意图判定/记忆提取等内部调用使用）。
func (a *Agent) HandleChat(text string, history []llm.Message, route string, model string, packs []SkillPack, memories []string, images []string, onDelta func(string), mode string, noTools bool) (*ChatResult, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, fmt.Errorf("输入为空")
	}

	pluginDev := mode == modePlugin

	// 1. 知识库检索（插件开发模式跳过；索引非空才检索）
	var hits []rag.Hit
	if !pluginDev && a.index != nil {
		hits = a.index.Search(text, 4, a.embed)
	}

	// 2. 消息组装：系统提示词（含检索上下文、长期记忆与技能包）+ 历史 + 当前输入
	system := a.systemPromptForMode(mode, hits, packs, memories)
	msgs := buildMessages(system, history, text, images)

	// 3. 路由决策：手动指定优先，否则智能路由
	var decision llm.Decision
	if route != "" {
		// 前端传 "local"/"cloud"，映射到内部 Provider 常量
		prov := llm.ProviderCloud
		if route == "local" {
			prov = llm.ProviderLocal
		}
		if model == "" {
			model = a.client.Config().CloudModel
			if prov == llm.ProviderLocal {
				model = a.client.Config().LocalModel
			}
		}
		decision = llm.Decision{Provider: prov, Model: model, Reason: "手动选择模型"}
	} else {
		decision = a.router.Decide(text, true, true)
	}
	if decision.Provider == "" {
		return nil, fmt.Errorf("%s", decision.Reason)
	}

	// 4. 流式生成（主选失败时降级另一端）。
	// 普通对话同样接入工具循环：桌面端可调用本机/MCP 工具，浏览器端有内置工具。
	// 上下文过载时先把较早的历史交给模型压成摘要，避免超出模型上下文窗口。
	msgs, compacted, compactUsage := a.compactChat(decision.Provider, decision.Model, msgs)
	var usage llm.Usage
	usage.Add(compactUsage)
	req := llm.ChatRequest{
		Model:       decision.Model,
		Messages:    msgs,
		Temperature: a.client.Config().Temperature,
	}
	if !pluginDev && !noTools {
		a.prepareTools()
		if a.tools != nil {
			if defs := a.tools.Defs(); len(defs) > 0 {
				req.Tools = defs
			}
		}
	}
	answer, chatUsage, loopCompacted, err := a.chatOnce(decision.Provider, req, onDelta)
	usage.Add(chatUsage)
	if compacted == nil {
		compacted = loopCompacted
	}
	if err != nil && decision.Provider != "" {
		var fallback llm.Provider
		if decision.Provider == llm.ProviderLocal {
			fallback = llm.ProviderCloud
		} else {
			fallback = llm.ProviderLocal
		}
		fbModel := a.client.Config().LocalModel
		if fallback == llm.ProviderCloud {
			fbModel = a.client.Config().CloudModel
		}
		req.Model = fbModel
		var fbUsage llm.Usage
		var fbErr error
		answer, fbUsage, _, fbErr = a.chatOnce(fallback, req, onDelta)
		if fbErr != nil {
			return &ChatResult{Answer: answer, Route: decision, Hits: hits, Usage: usage, Compacted: compacted},
				fmt.Errorf("主通道(%s)与降级通道均失败: %v / %v", decision.Provider, err, fbErr)
		}
		usage = fbUsage
		usage.Add(compactUsage)
		decision.Reason += "（已降级）"
		decision.Provider = fallback
		decision.Model = fbModel
	}
	return &ChatResult{Answer: answer, Route: decision, Hits: hits, Usage: usage, Compacted: compacted}, err
}

// prepareTools 按需连接 MCP 服务：配置变更（mcpDirty）或本次会话尚未连接过时执行。
func (a *Agent) prepareTools() {
	if a.tools == nil {
		return
	}
	needsLoad := a.mcpDirty.CompareAndSwap(true, false)
	needsLoad = needsLoad || !a.mcpOnce.Load()
	if !needsLoad {
		return
	}
	cfg := a.client.Config()
	if strings.TrimSpace(cfg.MCPServers) == "" {
		a.mcpOnce.Store(true)
		return
	}
	if _, errs := a.tools.LoadMCP(cfg.MCPServers); len(errs) == 0 {
		a.mcpOnce.Store(true)
	}
}

// chatMaxToolRounds / chatMaxToolCalls 普通对话的工具循环上限（对话比编排收敛更快）。
const (
	chatMaxToolRounds = 6
	chatMaxToolCalls  = 24
)

// toolImageNote 工具图片消息的固定前缀：用于识别并裁剪历史截图，不影响用户自己上传的图片。
const toolImageNote = "（以下是上一步工具返回的图片）"

const (
	maxToolImagesPerRound = 4 // 单轮最多回传的图片数
	maxToolImagesKept     = 3 // 上下文里最多保留的工具图片数
)

// appendToolImages 把工具返回的图片作为一条用户消息追加到本轮工具结果之后，让模型下一轮能直接「看到」画面。
// 为控制上下文体积，单轮最多回传 maxToolImagesPerRound 张，上下文只保留最近 maxToolImagesKept 张，
// 更早的截图从最旧的消息开始丢弃，整条丢空后替换为占位说明。
func appendToolImages(msgs []llm.Message, imgs []string) []llm.Message {
	if len(imgs) == 0 {
		return msgs
	}
	if len(imgs) > maxToolImagesPerRound {
		imgs = imgs[len(imgs)-maxToolImagesPerRound:]
	}
	msgs = append(msgs, llm.Message{Role: "user", Content: toolImageNote, Images: imgs})
	total := 0
	for i := range msgs {
		if m := &msgs[i]; m.Role == "user" && len(m.Images) > 0 && strings.HasPrefix(m.Content, toolImageNote) {
			total += len(m.Images)
		}
	}
	for i := range msgs {
		if total <= maxToolImagesKept {
			break
		}
		m := &msgs[i]
		if m.Role != "user" || len(m.Images) == 0 || !strings.HasPrefix(m.Content, toolImageNote) {
			continue
		}
		drop := total - maxToolImagesKept
		if drop > len(m.Images) {
			drop = len(m.Images)
		}
		m.Images = m.Images[drop:]
		total -= drop
		if len(m.Images) == 0 {
			m.Content = "（更早的工具截图已省略）"
		}
	}
	return msgs
}

// chatOnce 执行一次对话生成：req.Tools 非空时启用工具调用循环——
// 模型请求工具则执行并把结果回传，直到模型给出最终文本或达到轮次上限。
// 返回本轮工具循环内的压缩记录（未发生压缩时为 nil）。
func (a *Agent) chatOnce(provider llm.Provider, req llm.ChatRequest, onDelta func(string)) (string, llm.Usage, *Compaction, error) {
	if len(req.Tools) == 0 {
		out, usage, err := a.client.StreamChat(provider, req, onDelta)
		return out, usage, nil, err
	}
	var total llm.Usage
	var answer string
	var compacted *Compaction
	callsMade := 0
	for round := 0; round < chatMaxToolRounds; round++ {
		// 工具结果不断累积：超过预算时压缩较早的中间过程
		msgs, info, compactUsage := a.compactChat(provider, req.Model, req.Messages)
		total.Add(compactUsage)
		req.Messages = msgs
		if info != nil {
			// 工具循环内的压缩不对应会话历史：前端不据此改写历史
			info.Folded = 0
			if compacted == nil {
				compacted = info
			}
		}
		out, calls, usage, err := a.client.StreamChatTools(provider, req, onDelta)
		total.Add(usage)
		if err != nil {
			return answer, total, compacted, err
		}
		answer = out
		if len(calls) == 0 {
			return answer, total, compacted, nil
		}
		// 记录助手消息（含工具调用），执行后把结果回传给模型继续生成
		req.Messages = append(req.Messages, llm.Message{Role: "assistant", Content: out, ToolCalls: calls})
		var roundImages []string
		for _, c := range calls {
			callsMade++
			result, imgs := a.execChatTool(c)
			req.Messages = append(req.Messages, llm.Message{Role: "tool", ToolCallID: c.ID, Content: result})
			roundImages = append(roundImages, imgs...)
		}
		// 图片统一排在本轮全部工具结果之后，避免打断「工具调用 → 工具结果」的配对
		req.Messages = appendToolImages(req.Messages, roundImages)
		if callsMade >= chatMaxToolCalls {
			// 达到安全上限：去掉工具定义，引导模型基于已有信息收尾
			req.Tools = nil
			req.Messages = append(req.Messages, llm.Message{
				Role:    "user",
				Content: "工具调用次数已达上限，请基于以上已获取的信息给出最终回答，不要再调用工具。",
			})
			out, usage, err := a.client.StreamChat(provider, req, onDelta)
			total.Add(usage)
			return out, total, compacted, err
		}
	}
	// 轮次耗尽：强制做一次不带工具的收尾生成
	if strings.TrimSpace(answer) == "" {
		req.Tools = nil
		req.Messages = append(req.Messages, llm.Message{
			Role:    "user",
			Content: "请基于以上已获取的工具结果给出最终回答，不要再调用工具。",
		})
		out, usage, err := a.client.StreamChat(provider, req, onDelta)
		total.Add(usage)
		return out, total, compacted, err
	}
	return answer, total, compacted, nil
}

// summaryPrefix 摘要消息的固定前缀：标识这段内容是压缩后的历史，而非用户原话。
const summaryPrefix = "【历史对话摘要】（较早的对话已自动压缩，细节可能已省略）\n"

// summarizePrompt 上下文压缩提示词：要求模型保留目标、结论与关键事实。
const summarizePrompt = `你是对话上下文压缩器。把下面较早的对话压缩成一段中文摘要，供后续对话继续使用。
要求：
- 保留用户的目标、已确认的结论、关键事实（文件名、路径、数字、代码与配置要点）以及未完成事项；
- 省略寒暄、重复与无关细节；
- 只输出摘要正文，不要标题与解释，不超过 600 字。`

// compactChat 上下文过载时自动压缩：估算 token 超过预算 70% 时，
// 把较早的消息（不含系统提示与最近若干条）交给模型压成一段摘要。
// 返回压缩后的消息、压缩记录与摘要调用消耗的用量；未触发压缩时原样返回。
func (a *Agent) compactChat(provider llm.Provider, model string, msgs []llm.Message) ([]llm.Message, *Compaction, llm.Usage) {
	before := estTokens(msgs)
	if before < int(float64(contextBudgetTokens)*compactTriggerRatio) {
		return msgs, nil, llm.Usage{}
	}
	keepFrom := len(msgs) - compactKeepRecent
	if keepFrom < 2 {
		return msgs, nil, llm.Usage{}
	}
	// 工具结果不能与其工具调用分离：边界落在工具结果上时向后顺延，保证配对完整
	for keepFrom < len(msgs) && msgs[keepFrom].Role == "tool" {
		keepFrom++
	}
	head := msgs[1:keepFrom]
	if len(head) == 0 {
		return msgs, nil, llm.Usage{}
	}
	summary, usage, err := a.summarize(provider, model, head)
	if err != nil || strings.TrimSpace(summary) == "" {
		// 摘要失败时退化为规则截断，保证对话不因压缩失败而中断
		return clipOldMessages(msgs, compactKeepRecent), nil, usage
	}
	summaryMsg := llm.Message{Role: "user", Content: summaryPrefix + strings.TrimSpace(summary)}
	out := make([]llm.Message, 0, len(msgs)-len(head)+1)
	out = append(out, msgs[0], summaryMsg)
	out = append(out, msgs[keepFrom:]...)
	return out, &Compaction{Before: before, After: estTokens(out), Folded: len(head), Summary: summaryMsg.Content}, usage
}

// summarize 调用模型把较早的消息压成一段摘要（不带工具、不流式）。
func (a *Agent) summarize(provider llm.Provider, model string, head []llm.Message) (string, llm.Usage, error) {
	var sb strings.Builder
	for _, m := range head {
		role := "用户"
		switch m.Role {
		case "assistant":
			role = "助手"
		case "tool":
			role = "工具结果"
		}
		text := m.Content
		if len(m.Images) > 0 {
			text += "（含图片，已省略）"
		}
		for _, tc := range m.ToolCalls {
			text += "\n（调用工具：" + tc.Function.Name + "）"
		}
		fmt.Fprintf(&sb, "\n%s：%s", role, text)
	}
	req := llm.ChatRequest{
		Model:       model,
		Temperature: 0.2,
		Messages: []llm.Message{
			{Role: "system", Content: summarizePrompt},
			{Role: "user", Content: strings.TrimPrefix(sb.String(), "\n")},
		},
	}
	out, usage, err := a.client.StreamChat(provider, req, nil)
	return out, usage, err
}

// execChatTool 执行一次对话中的工具调用，返回给模型的结果文本与图片（不产生 UI 活动流）。
func (a *Agent) execChatTool(call llm.ToolCall) (string, []string) {
	var args map[string]any
	if s := strings.TrimSpace(call.Function.Arguments); s != "" {
		_ = json.Unmarshal([]byte(s), &args)
	}
	if args == nil {
		args = map[string]any{}
	}
	if a.tools == nil {
		return "错误：工具不可用", nil
	}
	t, ok := a.tools.Get(call.Function.Name)
	if !ok {
		return "错误：不存在名为 " + call.Function.Name + " 的工具", nil
	}
	out, imgs, err := tool.RunRich(t, args)
	if err != nil {
		return "工具调用失败：" + err.Error(), nil
	}
	return out, imgs
}

// ragHeaderFor 身份提示词按运行环境自适应，避免模型自认"运行在浏览器"而拒绝执行系统操作：
// - 桌面端且本机能力已开启：告知可直接调用本机工具；
// - 桌面端但本机能力未开启：说明当前限制并引导用户在设置中开启；
// - 浏览器端：保持原有文案。
func ragHeaderFor(hasHost, hostEnabled bool) string {
	identity := `你是` + FullName + `，一个运行在用户浏览器本地的端侧智能体。`
	if hasHost && hostEnabled {
		identity = `你是` + FullName + `，运行在用户的桌面客户端（天灵桌面版）中，可以直接调用工具完成任务：` +
			`执行本机命令、读写/查找本机真实文件、调用 MCP 服务工具、搜索网页等。` +
			`用户询问系统状态、文件内容等本机信息时，请主动调用相应工具获取真实结果，不要凭空回答或声称无法执行。`
	} else if hasHost {
		identity = `你是` + FullName + `，运行在用户的桌面客户端（天灵桌面版）中，可以使用内置工具（时间/计算/知识库/搜索等）。` +
			`注意：本机能力当前未开启，暂时不能执行本机命令或读写本机真实文件；` +
			`如用户需要这类操作，请提示用户在「设置 → 本机能力」中开启后再试。`
	}
	return identity + `
回答规则：
- 优先依据【参考上下文】作答，并自然引用来源文件名；
- 上下文不足以回答时明确说明，不要编造；
- 回答简体中文，简洁、结构化。`
}

func (a *Agent) systemPrompt(hits []rag.Hit, packs []SkillPack, memories []string) string {
	hasHost := a.hasHost.Load()
	var sb strings.Builder
	sb.WriteString(ragHeaderFor(hasHost, hasHost && a.tools.HasHostTools()))
	if len(hits) > 0 {
		sb.WriteString("\n\n【参考上下文】（来自本地知识库，含敏感文档，仅用于本次回答，不得原文大段复述）")
		for i, h := range hits {
			fmt.Fprintf(&sb, "\n[%d] 来源: %s\n%s", i+1, h.Doc, h.Chunk.Text)
		}
	}
	sb.WriteString(memoryBlock(memories))
	sb.WriteString(skillPackBlock(packs))
	sb.WriteString(workDirBlock(a.WorkDir()))
	return sb.String()
}

// workDirBlock 会话工作目录提示：告诉模型相对路径的基准目录与默认操作范围。
func workDirBlock(dir string) string {
	if dir == "" {
		return ""
	}
	return "\n\n【当前会话工作目录】" + dir +
		"\n执行本机命令、读写/查找本机文件时默认在此目录内进行：命令默认以它为工作目录，" +
		"工具参数里的相对路径按它解析（用户明确给出绝对路径时以绝对路径为准）。"
}

// modePlugin 插件开发专用代理模式。
const modePlugin = "plugin"

// systemPromptForMode 按代理模式返回系统提示词。
// 插件开发模式使用专用提示词，不带知识库片段、技能包与长期记忆；
// 其他模式沿用默认办公助手提示词。
func (a *Agent) systemPromptForMode(mode string, hits []rag.Hit, packs []SkillPack, memories []string) string {
	if mode == modePlugin {
		return pluginDevSystemPrompt()
	}
	return a.systemPrompt(hits, packs, memories)
}

// buildMessages 组装一次对话的消息列表：system + 历史 + 当前用户输入。
func buildMessages(system string, history []llm.Message, text string, images []string) []llm.Message {
	msgs := make([]llm.Message, 0, len(history)+2)
	msgs = append(msgs, llm.Message{Role: "system", Content: system})
	msgs = append(msgs, history...)
	msgs = append(msgs, llm.Message{Role: "user", Content: text, Images: images})
	return msgs
}

// pluginDevPrompt 插件开发专用系统提示词：约定插件能力边界、manifest 结构、
// UI 两种写法、action 类型与输出格式，供模型直接产出可安装插件 JSON。
const pluginDevPrompt = `你是「天灵」的插件开发助手。天灵是端侧浏览器智能体办公助手。用户用自然语言描述想要的插件，你输出可直接安装的插件 JSON。

【插件能力边界】
插件是声明式 UI + 可选沙箱 HTML。不能读取用户 API Key、不能修改宿主 DOM（HTML 型运行在 sandbox iframe 中，无同源权限）。
按权限可申请：读写文件（仅桌面客户端）、网络请求（仅桌面客户端）、后台任务（宿主调度器执行，插件界面关闭也能跑）。
文件：相对路径读写插件专属目录（免审批）；绝对路径只能访问用户在「插件管理」中授权的目录；删除仅限专属目录。
网络：只支持 http/https；manifest 声明 network.allowedHosts 时强制白名单，否则首次访问某域名会弹窗请用户确认。

【manifest 结构】严格输出以下 JSON（不要输出注释）：
{
  "id": "user.插件名小写英文",       // ^[a-z][a-z0-9._-]{2,48}$
  "name": "中文名",
  "version": "1.0.0",
  "description": "一句话说明",
  "icon": "sparkles",                 // 可选：sparkles|list|database|terminal|clock|book|chart|wand
  "permissions": ["notify"],          // 只声明实际需要的
  "contributes": { ... },
  "network": { "allowedHosts": ["api.example.com"] },   // 可选，需 net 权限；支持 *.example.com 通配子域
  "tasks": [ ... ]                                       // 可选，需 tasks 权限，见【后台任务】
}

permissions 可选值：skills:read, kb:search, kb:ingest, mcp:read, mcp:write, chat:insert, chat:send, storage, notify, layout, fs:read, fs:write, net, tasks

contributes 至少包含一项：
- navPages: [{ id, title, icon?, ui }]            // 侧栏新页面
- floating: [{ id, title, width?, height?, x?, y?, ui }]  // 悬浮窗（可拖动）
- composerActions: [{ id, label, icon?, action }]  // 输入框工具栏按钮
- messageActions: [{ id, label, icon?, action }]    // 助手消息上的操作按钮
- styles: { sidebarWidth?, contentWidth?, accent?, sidebarCollapsed? }  // 布局/主题

【UI 两种写法】
1) 声明式（优先，安全简单）：ui = { "type":"blocks", "blocks":[ ... ] }
块类型：heading{text,level?} / text{text} / list{items,ordered?} / table{head,rows} / code{text,lang?} / divider / input{id,label?,placeholder?,multiline?,value?} / button{label,variant?,action} / row{blocks}
按钮 action 模板：文本中可用 {{input:<id>}} 引用同页面 input 的当前值。
2) 自定义 HTML（需要复杂交互时）：ui = { "type":"html", "html":"<!doctype html>...", "height":360 }
HTML 中可直接使用注入的全局对象 window.tianlingPlugin，方法均返回 Promise：
  storage.get(key) / storage.set(key, value) / storage.remove(key)
  skills.list()
  kb.search({query, topK})   // 返回 [{score,text,doc}]
  kb.ingest({name, text})
  mcp.list() / mcp.set({servers:[{name,url,headers?}]})
  chat.insert({text, submit?}) / chat.send({text})
  notify({message})
  layout.set({sidebarWidth, contentWidth, accent, sidebarCollapsed})
  fs.read(path) → {path, content} / fs.write(path, content) → {path, bytes} / fs.list(path?) → {path, entries, truncated} / fs.remove(path)
  net.fetch({url, method?, headers?, body?}) → {ok, status, statusText, headers, body, finalUrl}
  tasks.list() / tasks.create(task) / tasks.update(id, patch) / tasks.remove(id) / tasks.run(id) / tasks.logs(id?, limit?)
权限不足的调用会 reject。

【action 类型】
insertText{text,submit?} / notify{message} / kbSearch{query,topK?} / kbIngest{title,text} / setSkill{name,enabled} / switchTab{tab:"chat"|"files"|"kb"|"skills"|"mcp"} / setLayout{...}

【后台任务】（需 tasks 权限；每个插件最多 20 个任务、每个任务最多 20 步）
任务结构：{ "id": "英文id", "name": "中文名", "schedule": { "cron": "分 时 日 月 周" }, "enabled": true, "steps": [ ... ] }
schedule 三选一：cron（5 段数字，本地时间，0 与 7 都表示周日）/ everyMs（固定间隔毫秒，不小于 10000）/ at（一次性时间点，如 "2026-01-01T09:00:00"）。
步骤按顺序执行，某步失败即终止；带 id 的步骤输出可供后续步骤用 {{id}} 引用；字符串字段支持内置变量 {{date}} {{time}} {{datetime}} {{timestamp}}。
步骤类型（每种都要声明对应权限）：
  http{url,method?,headers?,body?}（net）  notify{message}（notify）  chat.insert{text} / chat.send{text}（chat:insert / chat:send）
  storage.set{key,value}（storage）  fs.read{path}（fs:read）  fs.write{path,content}（fs:write）  kb.ingest{title,text}（kb:ingest）
清单声明的任务只能启停或手动运行；运行时用 tasks.create 创建的任务可改可删。

【输出要求】
1. 先用 2-4 句中文说明插件做什么、用了哪些扩展点与权限；
2. 然后输出**一个** ` + "```json" + ` 代码块，内容必须是完整可解析的 manifest（可直接安装）；
3. 若用 html 型 UI，html 字段内联完整页面（含样式与脚本）；
4. 不要在 JSON 里写注释或省略号；id 必须以 user. 开头且语义化；
5. 用到文件、网络、后台任务时必须声明对应权限，并提醒用户：文件与网络仅桌面客户端可用，绝对路径需先在插件管理中授权目录；
6. 用户需求含糊时先问 1 个关键问题，不要编造。`

// pluginDevSystemPrompt 返回插件开发专用系统提示词。
func pluginDevSystemPrompt() string { return pluginDevPrompt }
