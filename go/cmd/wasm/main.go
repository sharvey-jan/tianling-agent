//go:build js
// +build js

// 天灵办公智能体 WASM 入口。
// 编译目标：GOOS=js GOARCH=wasm。
// 通过全局对象 window.tianling 暴露 API：
//
//	getConfig() / setConfig(json)
//	chat(payload, onDelta)            → Promise<json>
//	ingestDoc(name, uint8array)       → Promise<json>
//	ingestText(name, text)            → Promise<json>
//	ragSearch(query, topK)            → json
//	ragList() / ragDelete(id) / ragStats()
//	reembed(onProgress)               → Promise<json>
//	skills()
//	tools()
//	sandboxRead(path)                 → json {path, content?, error?}
//	sandboxWrite(path, content)       → Promise<json {ok, error?}>
//	sandboxList(path?)                → Promise<json {entries:[{path,isDir,size,updatedAt}], error?}>
//	sandboxMkdir(path)                → Promise<json {ok, error?}>
//	sandboxRemove(path)               → Promise<json {ok, error?}>
//	sandboxVersions(path)             → Promise<json {versions:[{index,size,preview}], error?}>
//	sandboxReadVersion(path, index)   → Promise<json {content?, error?}>
//	sandboxRestore(path, index)       → Promise<json {ok, error?}>
//	orchPause()                       → json {ok}   请求编排暂停（同步，仅发信号）
//	orchResume()                      → json {ok}   解除编排暂停（同步，仅发信号）
package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"syscall/js"

	"tianling/agent/internal/agentcore"
	"tianling/agent/internal/doceng"
	"tianling/agent/internal/jshttp"
	"tianling/agent/internal/llm"
	"tianling/agent/internal/rag"
	"tianling/agent/internal/skill"
	"tianling/agent/internal/store"
	"tianling/agent/internal/tool"
)

const (
	keyConfig = "config"
	keyIndex  = "rag:index"
)

type app struct {
	st       *store.JSStorage
	client   *llm.Client
	router   *llm.Router
	index    *rag.Index
	registry *skill.Registry
	agent    *agentcore.Agent
	orch     *agentcore.Orchestrator
	tools    *tool.Registry
	cfg      llm.Config
	// 用户是否请求停止当前生成
	stopped atomic.Bool
}

func main() {
	a := &app{st: store.NewJSStorage()}

	// 加载配置
	if raw, err := a.st.Get(keyConfig); err == nil {
		a.cfg = llm.MergeConfig(raw)
	} else {
		a.cfg = llm.DefaultConfig()
	}
	a.client = llm.NewClient(a.cfg)
	a.client.SetStopCheck(a.stopped.Load)
	a.router = llm.NewRouter(a.client)
	a.index = rag.NewIndex()

	// 恢复知识库索引
	if raw, err := a.st.Get(keyIndex); err == nil {
		if err := a.index.Restore(raw); err != nil {
			consoleWarn("知识库索引恢复失败: " + err.Error())
		}
	}

	a.registry = skill.NewRegistry()
	a.agent = agentcore.New(a.client, a.router, a.index, a.buildEmbedder())

	// 敏感操作确认桥：调用前端注册的 window.__tlConfirm(action, detail) → Promise<bool>
	confirmFn := func(action, detail string) bool {
		fn := js.Global().Get("__tlConfirm")
		if fn.Type() != js.TypeFunction {
			return true // 前端未注册时放行
		}
		v, err := jshttp.Await(fn.Invoke(js.ValueOf(action), js.ValueOf(detail)))
		if err != nil {
			return false
		}
		return v.Truthy()
	}
	// 桌面本机能力：仅在 Electron preload 注入 __tlHost 时注册相关工具
	var hostOpt tool.HostCaller
	if js.Global().Get("__tlHost").Type() == js.TypeObject {
		hostOpt = hostCaller{}
	}
	tools := tool.NewRegistry(tool.Options{
		Client:  a.client,
		Router:  a.router,
		Index:   a.index,
		Embed:   func() rag.Embedder { return a.buildEmbedder() },
		Storage: a.st,
		Confirm: confirmFn,
		Host:    hostOpt,
	})
	a.tools = tools
	// 普通对话接入工具循环；桌面端（有 __tlHost）身份提示词与工具能力同步给 agent
	a.agent.SetTools(tools)
	if hostOpt != nil {
		a.agent.SetHostAvailable(true)
	}
	a.orch = agentcore.NewOrchestrator(a.client, a.router, a.index, a.buildEmbedder(), tools)

	// 暴露 API
	obj := js.Global().Get("Object").New()
	setFn(obj, "getConfig", a.jsGetConfig)
	setFn(obj, "setConfig", a.jsSetConfig)
	setFn(obj, "chat", a.jsChat)
	setFn(obj, "orchestrate", a.jsOrchestrate)
	setFn(obj, "ingestDoc", a.jsIngestDoc)
	setFn(obj, "ingestText", a.jsIngestText)
	setFn(obj, "extractDoc", a.jsExtractDoc)
	setFn(obj, "ragSearch", a.jsRagSearch)
	setFn(obj, "ragList", a.jsRagList)
	setFn(obj, "ragDelete", a.jsRagDelete)
	setFn(obj, "ragDeleteAsync", a.jsRagDeleteAsync)
	setFn(obj, "reloadIndex", a.jsReloadIndex)
	setFn(obj, "ragStats", a.jsRagStats)
	setFn(obj, "reembed", a.jsReembed)
	setFn(obj, "skills", a.jsSkills)
	setFn(obj, "tools", a.jsTools)
	setFn(obj, "sandboxRead", a.jsSandboxRead)
	setFn(obj, "sandboxWrite", a.jsSandboxWrite)
	setFn(obj, "sandboxList", a.jsSandboxList)
	setFn(obj, "sandboxMkdir", a.jsSandboxMkdir)
	setFn(obj, "sandboxRemove", a.jsSandboxRemove)
	setFn(obj, "sandboxVersions", a.jsSandboxVersions)
	setFn(obj, "sandboxReadVersion", a.jsSandboxReadVersion)
	setFn(obj, "sandboxRestore", a.jsSandboxRestore)
	setFn(obj, "stop", a.jsStop)
	setFn(obj, "orchPause", a.jsOrchPause)
	setFn(obj, "orchResume", a.jsOrchResume)
	setFn(obj, "setHostMode", a.jsSetHostMode)
	js.Global().Set("tianling", obj)

	consoleLog("天灵智能体内核已就绪 (Go WASM)")
	select {} // 常驻
}

func setFn(o js.Value, name string, fn func(this js.Value, args []js.Value) interface{}) {
	o.Set(name, js.FuncOf(fn))
}

// hostCaller 通过 preload 暴露的 window.__tlHost.run 调用 Electron 主进程。
// 参数以 JSON 解析成 JS 对象传入；返回值统一按 JSON 解析。
type hostCaller struct{}

func (hostCaller) Call(op string, args map[string]any) (string, error) {
	host := js.Global().Get("__tlHost")
	if host.Type() != js.TypeObject {
		return "", fmt.Errorf("本机能力仅在桌面客户端可用")
	}
	fn := host.Get("run")
	if fn.Type() != js.TypeFunction {
		return "", fmt.Errorf("本机能力接口不可用")
	}
	raw, err := json.Marshal(args)
	if err != nil {
		return "", err
	}
	argObj := js.Global().Get("JSON").Call("parse", string(raw))
	v, err := jshttp.Await(fn.Invoke(js.ValueOf(op), argObj))
	if err != nil {
		return "", err
	}
	if v.Type() == js.TypeObject {
		v = js.Global().Get("JSON").Call("stringify", v)
	}
	var res struct {
		Ok        bool   `json:"ok"`
		Output    string `json:"output"`
		Error     string `json:"error"`
		ExitCode  int    `json:"exitCode"`
		Truncated bool   `json:"truncated"`
	}
	if err := json.Unmarshal([]byte(v.String()), &res); err != nil {
		return "", fmt.Errorf("本机返回解析失败：%w", err)
	}
	if !res.Ok {
		if strings.TrimSpace(res.Error) == "" {
			res.Error = "执行失败"
		}
		return "", fmt.Errorf("%s", res.Error)
	}
	out := strings.TrimSpace(res.Output)
	if res.Truncated {
		out += "\n…（输出已截断）"
	}
	if res.ExitCode != 0 {
		out += fmt.Sprintf("\n（退出码 %d）", res.ExitCode)
	}
	if out == "" {
		out = "（无输出）"
	}
	return out, nil
}

// jsSetHostMode 同步本机能力开关：off 时从工具列表中移除本机工具。
func (a *app) jsSetHostMode(this js.Value, args []js.Value) interface{} {
	mode := "off"
	if len(args) > 0 {
		mode = args[0].String()
	}
	if a.tools != nil {
		a.tools.SetHostEnabled(mode != "off")
	}
	return true
}

func consoleLog(msg string)  { js.Global().Get("console").Call("log", "[tianling] "+msg) }
func consoleWarn(msg string) { js.Global().Get("console").Call("warn", "[tianling] "+msg) }

// buildEmbedder 返回本地向量生成器（未配置模型时返回哈希回退）。
func (a *app) buildEmbedder() rag.Embedder {
	if a.cfg.EmbedModel != "" {
		return rag.NewOllamaEmbedder(a.client, a.cfg.EmbedModel)
	}
	return rag.NewHashEmbedder()
}

// persistIndex 异步保存索引。
// IndexedDB 写入需要等待 JS Promise；若在 JS 同步回调里阻塞等待，
// Go 运行时会把当前回调 goroutine 与常驻的 main goroutine 判定为死锁，
// 因此写入统一放到独立 goroutine 中执行。
func (a *app) persistIndex() {
	raw, err := a.index.Marshal()
	if err != nil {
		return
	}
	runAsync(func() {
		if err := a.st.Set(keyIndex, raw); err != nil {
			consoleWarn("索引持久化失败: " + err.Error())
		}
	})
}

// persistIndexNow 同步等待索引落盘（在 runAsync 的 goroutine 内调用）。
// 索引 Worker 需要「写入完成」后再通知主线程热重载，因此不能 fire-and-forget。
func (a *app) persistIndexNow() {
	raw, err := a.index.Marshal()
	if err != nil {
		return
	}
	if err := a.st.Set(keyIndex, raw); err != nil {
		consoleWarn("索引持久化失败: " + err.Error())
	}
}

func (a *app) persistConfig() {
	raw, _ := json.Marshal(a.cfg)
	runAsync(func() {
		if err := a.st.Set(keyConfig, raw); err != nil {
			consoleWarn("配置持久化失败: " + err.Error())
		}
	})
}

// ---- JS API 实现 ----

func (a *app) jsGetConfig(this js.Value, args []js.Value) interface{} {
	raw, _ := json.Marshal(a.cfg)
	return string(raw)
}

func (a *app) jsSetConfig(this js.Value, args []js.Value) interface{} {
	a.cfg = llm.MergeConfig([]byte(args[0].String()))
	a.client.SetConfig(a.cfg)
	a.agent.SetEmbedder(a.buildEmbedder())
	a.agent.MarkMcpDirty() // MCP 配置可能变化，下次对话前重新连接
	a.persistConfig()
	return js.ValueOf(true)
}

// chatPayload 前端传入的对话负载。
type chatPayload struct {
	Text     string                `json:"text"`
	History  []llm.Message         `json:"history"`
	Route    string                `json:"route"` // 手动指定通道：local / cloud，空则智能路由
	Model    string                `json:"model"` // 手动指定模型名
	Images   []string              `json:"images"`
	Packs    []agentcore.SkillPack `json:"packs"`             // 技能市场启用的技能包，注入系统提示词
	Memories []string              `json:"memories"`          // 用户长期记忆，注入系统提示词
	Mode     string                `json:"mode,omitempty"`    // 专用代理模式：空为普通办公助手，"plugin" 为插件开发
	NoTools  bool                  `json:"noTools,omitempty"` // 内部调用（意图判定/记忆提取）不注入工具
	WorkDir  string                `json:"workDir,omitempty"` // 当前会话工作目录：本机工具的默认目录
}

// runAsync 在独立 goroutine 中执行异步工作，避免在 JS 回调内阻塞导致死锁。
func runAsync(body func()) {
	go body()
}

func (a *app) jsChat(this js.Value, args []js.Value) interface{} {
	payload := args[0].String()
	onDelta := args[1]

	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve, reject := pargs[0], pargs[1]
		a.stopped.Store(false)
		runAsync(func() {
			var p chatPayload
			if err := json.Unmarshal([]byte(payload), &p); err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			deltaFn := js.FuncOf(func(this js.Value, dargs []js.Value) interface{} {
				if onDelta.Type() == js.TypeFunction {
					onDelta.Invoke(js.ValueOf(dargs[0].String()))
				}
				return js.Undefined()
			})
			defer deltaFn.Release()

			// 会话工作目录按次设置：提示词告知模型，本机工具据此取默认目录
			a.agent.SetWorkDir(p.WorkDir)
			a.tools.SetWorkDir(p.WorkDir)

			res, err := a.agent.HandleChat(p.Text, p.History, p.Route, p.Model, p.Packs, p.Memories, p.Images, func(s string) {
				deltaFn.Invoke(js.ValueOf(s))
			}, p.Mode, p.NoTools)
			if res == nil && err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			raw, _ := json.Marshal(res)
			if err != nil {
				// 部分成功（含降级失败信息）仍返回结果与错误说明
				wrap := map[string]interface{}{
					"result": json.RawMessage(raw),
					"error":  err.Error(),
				}
				wraw, _ := json.Marshal(wrap)
				resolve.Invoke(js.ValueOf(string(wraw)))
				return
			}
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	// handler 在 Promise executor 中同步调用，其生命周期由 Go 堆保持
	return js.Global().Get("Promise").New(handler)
}

// orchRerun 失败步骤单独重跑的负载：跳过 Planner/Critic，只执行计划中的某一步。
type orchRerun struct {
	Plan      json.RawMessage `json:"plan"`      // 完整计划 JSON：{"goal":"...","steps":[...]}
	StepIndex int             `json:"stepIndex"` // 要重跑的步骤下标
	Task      string          `json:"task"`      // 原始任务文本（作为 Worker 的任务目标）
	Outputs   []string        `json:"outputs"`   // 可选：各步骤已有产出（按步骤下标对齐；DAG 计划下 Go 侧按 deps 过滤）
}

// orchPayload 前端传入的编排负载。
type orchPayload struct {
	Task       string                `json:"task"`
	History    []llm.Message         `json:"history"`
	ReviewPlan bool                  `json:"reviewPlan"`        // 规划后是否等待用户确认
	Packs      []agentcore.SkillPack `json:"packs"`             // 技能市场启用的技能包，注入规划与执行提示
	Memories   []string              `json:"memories"`          // 用户长期记忆，注入 Worker 系统提示词
	Rerun      *orchRerun            `json:"rerun"`             // 非空时进入单步重跑模式
	WorkDir    string                `json:"workDir,omitempty"` // 当前会话工作目录：本机工具的默认目录
}

// jsOrchestrate 多智能体编排：payload 为 {task}，onEvent(evType, payloadJSON) 接收编排事件流，
// 返回 Promise<OrchResultJSON>；失败时 reject。
func (a *app) jsOrchestrate(this js.Value, args []js.Value) interface{} {
	payload := args[0].String()
	onEvent := args[1]

	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve, reject := pargs[0], pargs[1]
		a.stopped.Store(false)
		runAsync(func() {
			var p orchPayload
			if err := json.Unmarshal([]byte(payload), &p); err != nil {
				reject.Invoke(js.ValueOf("任务为空或格式错误"))
				return
			}
			if p.Rerun == nil && strings.TrimSpace(p.Task) == "" {
				reject.Invoke(js.ValueOf("任务为空或格式错误"))
				return
			}
			evFn := js.FuncOf(func(this js.Value, eargs []js.Value) interface{} {
				if onEvent.Type() == js.TypeFunction && len(eargs) >= 2 {
					onEvent.Invoke(js.ValueOf(eargs[0].String()), js.ValueOf(eargs[1].String()))
				}
				return js.Undefined()
			})
			defer evFn.Release()

			// 技能包按次设置：与 planReviewer 相同的每次运行前注入模式
			a.orch.SetSkillPacks(p.Packs)
			// 用户长期记忆按次设置，注入 Worker 系统提示词
			a.orch.SetMemories(p.Memories)
			// 会话工作目录按次设置：Worker 提示词告知模型，本机工具据此取默认目录
			a.orch.SetWorkDir(p.WorkDir)
			a.tools.SetWorkDir(p.WorkDir)

			// ---- 单步重跑模式：跳过 Planner/Critic，只执行目标步骤 ----
			if p.Rerun != nil {
				task := strings.TrimSpace(p.Rerun.Task)
				if task == "" {
					task = p.Task
				}
				if task == "" {
					reject.Invoke(js.ValueOf("重跑缺少任务文本"))
					return
				}
				res, rerr := a.orch.RunStep(task, p.Rerun.Plan, p.Rerun.StepIndex, p.Rerun.Outputs, p.History, func(evType, raw string) {
					evFn.Invoke(js.ValueOf(evType), js.ValueOf(raw))
				})
				if rerr != nil {
					reject.Invoke(js.ValueOf(rerr.Error()))
					return
				}
				out, _ := json.Marshal(res)
				resolve.Invoke(js.ValueOf(string(out)))
				return
			}

			// 计划确认桥：调用前端 window.__tlPlanReview(planJSON) → Promise<修改后的 planJSON | null>
			if p.ReviewPlan {
				a.orch.SetPlanReviewer(func(planJSON string) (string, error) {
					fn := js.Global().Get("__tlPlanReview")
					if fn.Type() != js.TypeFunction {
						return "", nil
					}
					v, aerr := jshttp.Await(fn.Invoke(js.ValueOf(planJSON)))
					if aerr != nil {
						return "", aerr
					}
					if v.IsNull() || v.IsUndefined() {
						return "", agentcore.ErrPlanCancelled
					}
					return v.String(), nil
				})
			} else {
				a.orch.SetPlanReviewer(nil)
			}

			res, err := a.orch.Run(p.Task, p.History, func(evType, raw string) {
				evFn.Invoke(js.ValueOf(evType), js.ValueOf(raw))
			})
			if err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			out, _ := json.Marshal(res)
			resolve.Invoke(js.ValueOf(string(out)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

func (a *app) jsIngestDoc(this js.Value, args []js.Value) interface{} {
	name := args[0].String()
	data := args[1]

	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve, reject := pargs[0], pargs[1]
		runAsync(func() {
			buf := make([]byte, data.Length())
			js.CopyBytesToGo(buf, data)
			text, err := doceng.Extract(name, buf)
			if err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			doc, err := a.index.AddDoc(name, text, a.buildEmbedder())
			if err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			a.persistIndexNow()
			raw, _ := json.Marshal(doc)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsExtractDoc 只解析文档文本、不写入知识库，供对话附件把 Office 文件内容注入上下文。
func (a *app) jsExtractDoc(this js.Value, args []js.Value) interface{} {
	name := args[0].String()
	data := args[1]

	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve, reject := pargs[0], pargs[1]
		runAsync(func() {
			buf := make([]byte, data.Length())
			js.CopyBytesToGo(buf, data)
			text, err := doceng.Extract(name, buf)
			if err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			raw, _ := json.Marshal(map[string]interface{}{"text": text, "chars": len([]rune(text))})
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

func (a *app) jsIngestText(this js.Value, args []js.Value) interface{} {
	name := args[0].String()
	text := args[1].String()

	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve, reject := pargs[0], pargs[1]
		runAsync(func() {
			doc, err := a.index.AddDoc(name, text, a.buildEmbedder())
			if err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			a.persistIndexNow()
			raw, _ := json.Marshal(doc)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsRagSearch 检索知识库。返回 Promise<JSON 数组>：
// Search 内部可能调用 embedding（jshttp 等待 fetch Promise），
// 同步桥会在 JS 回调里阻塞主线程而死锁，必须走异步 goroutine。
func (a *app) jsRagSearch(this js.Value, args []js.Value) interface{} {
	query := args[0].String()
	k := 4
	if len(args) > 1 && !args[1].IsUndefined() {
		k = args[1].Int()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			hits := a.index.Search(query, k, a.buildEmbedder())
			if hits == nil {
				hits = []rag.Hit{}
			}
			raw, _ := json.Marshal(hits)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

func (a *app) jsRagList(this js.Value, args []js.Value) interface{} {
	docs := a.index.Docs()
	if docs == nil {
		docs = []rag.Doc{}
	}
	raw, _ := json.Marshal(docs)
	return string(raw)
}

func (a *app) jsRagDelete(this js.Value, args []js.Value) interface{} {
	id := args[0].String()
	if err := a.index.RemoveDoc(id); err != nil {
		return js.ValueOf(false)
	}
	a.persistIndex()
	return js.ValueOf(true)
}

// jsRagDeleteAsync 删除文档并等待索引落盘，供索引 Worker 使用。
func (a *app) jsRagDeleteAsync(this js.Value, args []js.Value) interface{} {
	id := args[0].String()
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve, reject := pargs[0], pargs[1]
		runAsync(func() {
			if err := a.index.RemoveDoc(id); err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			a.persistIndexNow()
			resolve.Invoke(js.ValueOf(true))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsReloadIndex 从 IndexedDB 重新加载索引快照：索引 Worker 写入后，主内核热重载。
func (a *app) jsReloadIndex(this js.Value, args []js.Value) interface{} {
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve, reject := pargs[0], pargs[1]
		runAsync(func() {
			raw, err := a.st.Get(keyIndex)
			if err != nil {
				if err == store.ErrNotFound {
					resolve.Invoke(js.ValueOf(true))
					return
				}
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			if err := a.index.Restore(raw); err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			resolve.Invoke(js.ValueOf(true))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

func (a *app) jsRagStats(this js.Value, args []js.Value) interface{} {
	raw, _ := json.Marshal(a.index.Stats())
	return string(raw)
}

// jsReembed 对未向量化的存量分块补做向量化（配置本地向量模型后调用）。
func (a *app) jsReembed(this js.Value, args []js.Value) interface{} {
	onProgress := args[0]
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve, reject := pargs[0], pargs[1]
		runAsync(func() {
			emb := a.buildEmbedder()
			if _, ok := emb.(*rag.HashEmbedder); ok {
				reject.Invoke(js.ValueOf("未配置本地向量化模型（embedModel）"))
				return
			}
			n, err := a.index.EmbedAll(emb, func(done, total int) {
				if onProgress.Type() == js.TypeFunction {
					onProgress.Invoke(js.ValueOf(done), js.ValueOf(total))
				}
			})
			if err != nil {
				reject.Invoke(js.ValueOf(err.Error()))
				return
			}
			a.persistIndexNow()
			resolve.Invoke(js.ValueOf(n))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

func (a *app) jsSkills(this js.Value, args []js.Value) interface{} {
	raw, _ := json.Marshal(a.registry.List())
	return string(raw)
}

// jsTools 返回智能体可用工具/技能元信息。
func (a *app) jsTools(this js.Value, args []js.Value) interface{} {
	if a.tools == nil {
		return "[]"
	}
	raw, _ := json.Marshal(a.tools.Info())
	return string(raw)
}

// jsSandboxRead 读取沙箱文件内容（供前端查看/下载智能体产物）。
// 返回 Promise<{"path":"...","content":"...","error"?:string}>。
// 冷加载时 ensure() 经 IndexedDB 读文件索引，须异步等待避免 JS 回调内死锁。
func (a *app) jsSandboxRead(this js.Value, args []js.Value) interface{} {
	path := ""
	if len(args) > 0 {
		path = args[0].String()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			resp := map[string]string{"path": path}
			if a.tools == nil {
				resp["error"] = "沙箱未初始化"
			} else if content, err := a.tools.ReadSandboxFile(path); err != nil {
				resp["error"] = err.Error()
			} else {
				resp["content"] = content
			}
			raw, _ := json.Marshal(resp)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsSandboxWrite 写入沙箱文件（覆盖旧内容前自动生成历史快照），供前端在线编辑保存。
// 返回 Promise<{"ok":true}> 或 Promise<{"ok":false,"error":"..."}>。
// 内部涉及 IndexedDB 读写，须在独立 goroutine 中阻塞等待，避免 JS 回调内死锁。
func (a *app) jsSandboxWrite(this js.Value, args []js.Value) interface{} {
	path, content := "", ""
	if len(args) > 0 {
		path = args[0].String()
	}
	if len(args) > 1 {
		content = args[1].String()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			resp := map[string]interface{}{"ok": true}
			if a.tools == nil {
				resp["ok"] = false
				resp["error"] = "沙箱未初始化"
			} else if err := a.tools.WriteSandboxFile(path, content); err != nil {
				resp["ok"] = false
				resp["error"] = err.Error()
			}
			raw, _ := json.Marshal(resp)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsSandboxList 返回以 path 为根的全沙箱文件树扁平条目（含子目录全部内容），
// 前端据此自行组树。path 缺省时列出根目录。
// 返回 Promise<{"entries":[{path,isDir,size,updatedAt}],"error"?:string}>。
// 冷加载时 ensure() 经 IndexedDB 读文件索引，须异步等待避免 JS 回调内死锁。
func (a *app) jsSandboxList(this js.Value, args []js.Value) interface{} {
	path := ""
	if len(args) > 0 {
		path = args[0].String()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			entries := []tool.SandboxEntry{}
			resp := map[string]interface{}{"entries": entries}
			if a.tools == nil {
				resp["error"] = "沙箱未初始化"
			} else if list, err := a.tools.ListSandboxEntries(path); err != nil {
				resp["error"] = err.Error()
			} else if list != nil {
				resp["entries"] = list
			}
			raw, _ := json.Marshal(resp)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsSandboxMkdir 在沙箱中创建目录（可一次创建多级，父目录自动补建）。
// 返回 Promise<{"ok":true}> 或 Promise<{"ok":false,"error":"..."}>。
func (a *app) jsSandboxMkdir(this js.Value, args []js.Value) interface{} {
	path := ""
	if len(args) > 0 {
		path = args[0].String()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			resp := map[string]interface{}{"ok": true}
			if a.tools == nil {
				resp["ok"] = false
				resp["error"] = "沙箱未初始化"
			} else if err := a.tools.SandboxMkdir(path); err != nil {
				resp["ok"] = false
				resp["error"] = err.Error()
			}
			raw, _ := json.Marshal(resp)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsSandboxRemove 删除沙箱中的文件或目录（目录连同子项一起删除）。
// 删除确认由前端弹窗完成后才调用本桥。
// 返回 Promise<{"ok":true}> 或 Promise<{"ok":false,"error":"..."}>。
func (a *app) jsSandboxRemove(this js.Value, args []js.Value) interface{} {
	path := ""
	if len(args) > 0 {
		path = args[0].String()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			resp := map[string]interface{}{"ok": true}
			if a.tools == nil {
				resp["ok"] = false
				resp["error"] = "沙箱未初始化"
			} else if err := a.tools.SandboxRemove(path); err != nil {
				resp["ok"] = false
				resp["error"] = err.Error()
			}
			raw, _ := json.Marshal(resp)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsSandboxVersions 返回沙箱文件的历史快照摘要列表（最新在前）。
// 返回 Promise<{"versions":[{index,size,preview}],"error"?:string}>。
func (a *app) jsSandboxVersions(this js.Value, args []js.Value) interface{} {
	path := ""
	if len(args) > 0 {
		path = args[0].String()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			versions := []tool.SandboxVersion{}
			resp := map[string]interface{}{"versions": versions}
			if a.tools == nil {
				resp["error"] = "沙箱未初始化"
			} else if list, err := a.tools.SandboxVersions(path); err != nil {
				resp["error"] = err.Error()
			} else if list != nil {
				resp["versions"] = list
			}
			raw, _ := json.Marshal(resp)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsSandboxReadVersion 读取沙箱文件指定历史快照的完整内容。
// 返回 Promise<{"content":"..."}> 或 Promise<{"error":"..."}>。
func (a *app) jsSandboxReadVersion(this js.Value, args []js.Value) interface{} {
	path, index := "", -1
	if len(args) > 0 {
		path = args[0].String()
	}
	if len(args) > 1 {
		index = args[1].Int()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			resp := map[string]string{}
			if a.tools == nil {
				resp["error"] = "沙箱未初始化"
			} else if content, err := a.tools.ReadSandboxVersion(path, index); err != nil {
				resp["error"] = err.Error()
			} else {
				resp["content"] = content
			}
			raw, _ := json.Marshal(resp)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsSandboxRestore 把沙箱文件回滚到指定历史快照（回滚前的当前内容会生成新快照）。
// 返回 Promise<{"ok":true}> 或 Promise<{"ok":false,"error":"..."}>。
func (a *app) jsSandboxRestore(this js.Value, args []js.Value) interface{} {
	path, index := "", -1
	if len(args) > 0 {
		path = args[0].String()
	}
	if len(args) > 1 {
		index = args[1].Int()
	}
	handler := js.FuncOf(func(this js.Value, pargs []js.Value) interface{} {
		resolve := pargs[0]
		runAsync(func() {
			resp := map[string]interface{}{"ok": true}
			if a.tools == nil {
				resp["ok"] = false
				resp["error"] = "沙箱未初始化"
			} else if err := a.tools.RestoreSandboxVersion(path, index); err != nil {
				resp["ok"] = false
				resp["error"] = err.Error()
			}
			raw, _ := json.Marshal(resp)
			resolve.Invoke(js.ValueOf(string(raw)))
		})
		return js.Undefined()
	})
	return js.Global().Get("Promise").New(handler)
}

// jsStop 请求停止当前正在进行的生成 / 编排。
// 除置位停止标志外，同时 abort 掉进行中的流式 fetch：当服务端悬挂
// （reader.read() 永不返回）时，仅靠标志位轮询无法打断读操作。
func (a *app) jsStop(this js.Value, args []js.Value) interface{} {
	a.stopped.Store(true)
	jshttp.AbortAll()
	return js.ValueOf(true)
}

// jsOrchPause 请求编排暂停：仅置位暂停标志，执行流在下一个安全暂停点挂起。
// 同步方法安全——不阻塞、不等待执行流。返回 {"ok":true}（重复暂停幂等返回 ok）。
func (a *app) jsOrchPause(this js.Value, args []js.Value) interface{} {
	raw, _ := json.Marshal(map[string]bool{"ok": a.orch.Pause()})
	return string(raw)
}

// jsOrchResume 解除编排暂停。未处于暂停态（含编排已结束）时返回 {"ok":false}，不阻塞。
func (a *app) jsOrchResume(this js.Value, args []js.Value) interface{} {
	raw, _ := json.Marshal(map[string]bool{"ok": a.orch.Resume()})
	return string(raw)
}
