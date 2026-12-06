// Package agentcore 智能体运行时：编排 检索增强 → 路由决策 → 流式生成，
// 是天灵端侧智能体的执行核心。
package agentcore

import (
	"fmt"
	"strings"

	"tianling/agent/internal/llm"
	"tianling/agent/internal/rag"
)

// Agent 智能体。
type Agent struct {
	client *llm.Client
	router *llm.Router
	index  *rag.Index
	embed  rag.Embedder
}

// New 创建智能体。
func New(client *llm.Client, router *llm.Router, index *rag.Index, embed rag.Embedder) *Agent {
	return &Agent{client: client, router: router, index: index, embed: embed}
}

// SetEmbedder 更新向量生成器（本地模型可用性变化时）。
func (a *Agent) SetEmbedder(e rag.Embedder) { a.embed = e }

// ChatResult 一次对话的执行结果。
type ChatResult struct {
	Answer string       `json:"answer"`
	Route  llm.Decision `json:"route"`
	Hits   []rag.Hit    `json:"hits"`
	Usage  llm.Usage    `json:"usage"` // 本次对话的 token 用量（真实 usage，缺失时为估算值）
}

// HandleChat 处理一轮对话：
// 1) 知识库检索增强 2) 智能路由（route/model 非空时用手动指定值覆盖）3) 流式生成（增量通过 onDelta 回调）。
// packs 为技能市场启用的技能包，memories 为用户长期记忆，都会注入系统提示词。
// mode 为专用代理模式：空为普通办公助手，"plugin" 为插件开发（使用专用提示词并跳过知识库检索，
// 同时忽略技能包与长期记忆，避免干扰插件 JSON 输出；历史对话仍生效）。
func (a *Agent) HandleChat(text string, history []llm.Message, route string, model string, packs []SkillPack, memories []string, images []string, onDelta func(string), mode string) (*ChatResult, error) {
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
	system := systemPromptForMode(mode, hits, packs, memories)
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

	// 4. 流式生成（主选失败时降级另一端）
	req := llm.ChatRequest{
		Model:       decision.Model,
		Messages:    msgs,
		Temperature: a.client.Config().Temperature,
	}
	answer, usage, err := a.client.StreamChat(decision.Provider, req, onDelta)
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
		answer, fbUsage, fbErr = a.client.StreamChat(fallback, req, onDelta)
		if fbErr != nil {
			return &ChatResult{Answer: answer, Route: decision, Hits: hits, Usage: usage},
				fmt.Errorf("主通道(%s)与降级通道均失败: %v / %v", decision.Provider, err, fbErr)
		}
		usage = fbUsage
		decision.Reason += "（已降级）"
		decision.Provider = fallback
		decision.Model = fbModel
	}
	return &ChatResult{Answer: answer, Route: decision, Hits: hits, Usage: usage}, err
}

const ragHeader = `你是` + FullName + `，一个运行在用户浏览器本地的端侧智能体。
回答规则：
- 优先依据【参考上下文】作答，并自然引用来源文件名；
- 上下文不足以回答时明确说明，不要编造；
- 回答简体中文，简洁、结构化。`

func systemPrompt(hits []rag.Hit, packs []SkillPack, memories []string) string {
	var sb strings.Builder
	sb.WriteString(ragHeader)
	if len(hits) > 0 {
		sb.WriteString("\n\n【参考上下文】（来自本地知识库，含敏感文档，仅用于本次回答，不得原文大段复述）")
		for i, h := range hits {
			fmt.Fprintf(&sb, "\n[%d] 来源: %s\n%s", i+1, h.Doc, h.Chunk.Text)
		}
	}
	sb.WriteString(memoryBlock(memories))
	sb.WriteString(skillPackBlock(packs))
	return sb.String()
}

// modePlugin 插件开发专用代理模式。
const modePlugin = "plugin"

// systemPromptForMode 按代理模式返回系统提示词。
// 插件开发模式使用专用提示词，不带知识库片段、技能包与长期记忆；
// 其他模式沿用默认办公助手提示词。
func systemPromptForMode(mode string, hits []rag.Hit, packs []SkillPack, memories []string) string {
	if mode == modePlugin {
		return pluginDevSystemPrompt()
	}
	return systemPrompt(hits, packs, memories)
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
插件是声明式 UI + 可选沙箱 HTML。不能访问网络、不能读取用户 API Key、不能修改宿主 DOM（HTML 型运行在 sandbox iframe 中，无同源权限）。

【manifest 结构】严格输出以下 JSON（不要输出注释）：
{
  "id": "user.插件名小写英文",       // ^[a-z][a-z0-9._-]{2,48}$
  "name": "中文名",
  "version": "1.0.0",
  "description": "一句话说明",
  "icon": "sparkles",                 // 可选：sparkles|list|database|terminal|clock|book|chart|wand
  "permissions": ["notify"],          // 只声明实际需要的
  "contributes": { ... }
}

permissions 可选值：skills:read, kb:search, kb:ingest, mcp:read, mcp:write, chat:insert, chat:send, storage, notify, layout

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
权限不足的调用会 reject。

【action 类型】
insertText{text,submit?} / notify{message} / kbSearch{query,topK?} / kbIngest{title,text} / setSkill{name,enabled} / switchTab{tab:"chat"|"files"|"kb"|"skills"|"mcp"} / setLayout{...}

【输出要求】
1. 先用 2-4 句中文说明插件做什么、用了哪些扩展点与权限；
2. 然后输出**一个** ` + "```json" + ` 代码块，内容必须是完整可解析的 manifest（可直接安装）；
3. 若用 html 型 UI，html 字段内联完整页面（含样式与脚本）；
4. 不要在 JSON 里写注释或省略号；id 必须以 user. 开头且语义化；
5. 用户需求含糊时先问 1 个关键问题，不要编造。`

// pluginDevSystemPrompt 返回插件开发专用系统提示词。
func pluginDevSystemPrompt() string { return pluginDevPrompt }
