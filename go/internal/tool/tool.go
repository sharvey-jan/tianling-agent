// Package tool 提供可被大模型调用的执行器：
// 内置工具（时间/计算/知识库/网络搜索）、技能（Prompt 技能）、MCP 工具。
package tool

import (
	"fmt"
	"strconv"
	"strings"
	"sync/atomic"

	"tianling/agent/internal/llm"
	"tianling/agent/internal/rag"
	"tianling/agent/internal/store"
)

// Kind 工具的 UI 类型，与前端活动流样式对应。
type Kind string

const (
	KindTool  Kind = "tool"  // 内置工具函数
	KindSkill Kind = "skill" // 技能（Prompt 能力）
	KindMCP   Kind = "mcp"   // MCP 服务工具
	KindWeb   Kind = "web"   // 网络搜索
	KindKB    Kind = "kb"    // 知识库检索
	KindFile  Kind = "file"  // 沙箱文件操作
	KindShell Kind = "shell" // Windows 命令（桌面端）
	KindPC    Kind = "pc"    // 真实文件系统（桌面端）
)

// HostCaller 桌面主进程能力：由 cmd/wasm 注入，非桌面环境为 nil。
type HostCaller interface {
	Call(op string, args map[string]any) (string, error)
}

// Tool 可被模型调用的能力。
type Tool interface {
	Name() string        // 暴露给模型的函数名
	Description() string // 能力说明
	Schema() string      // JSON Schema 参数声明
	Kind() Kind          // UI 类型
	Display() string     // 界面显示名
	Run(args map[string]any) (string, error)
}

// ImageTool 可额外返回图片（dataURL）的工具：图片会在下一轮作为用户消息回传给模型，
// 让模型能直接「看到」工具产出的画面（如模拟器截图、桌面截图）。
type ImageTool interface {
	RunWithImages(args map[string]any) (string, []string, error)
}

// RunRich 执行工具并返回文本与图片；未实现 ImageTool 的工具只返回文本。
func RunRich(t Tool, args map[string]any) (string, []string, error) {
	if it, ok := t.(ImageTool); ok {
		return it.RunWithImages(args)
	}
	out, err := t.Run(args)
	return out, nil, err
}

// Options 构建注册表所需的依赖。
type Options struct {
	Client  *llm.Client
	Router  *llm.Router
	Index   *rag.Index
	Embed   func() rag.Embedder
	Storage store.Storage
	// Confirm 敏感操作（如删除沙箱文件）前的用户确认；返回 false 表示拒绝执行。
	// 为 nil 时视为直接放行（原生单测环境）。
	Confirm func(action, detail string) bool
	// Host 桌面本机能力（命令 / 真实文件）；为 nil 时不注册相关工具（浏览器环境）。
	Host HostCaller
}

// Registry 工具注册表。
type Registry struct {
	opts        Options
	all         []Tool
	byName      map[string]Tool
	sb          *sandbox
	hostTools   []Tool
	hostEnabled bool
	// workDir 当前会话工作目录（string）：本机工具的默认目录，空串表示不指定。
	// 每次对话前由入口层设置，与对话请求可能不在同一 goroutine，用原子值保护。
	workDir atomic.Value
}

// NewRegistry 创建注册表并装载内置工具与技能。
func NewRegistry(opts Options) *Registry {
	r := &Registry{opts: opts, byName: map[string]Tool{}}
	r.registerBuiltins()
	r.registerSkills()
	r.registerSandbox()
	if opts.Host != nil {
		r.registerHost(opts.Host)
		r.hostEnabled = true
	}
	return r
}

// registerHost 注册桌面本机工具（命令 / 真实文件系统）。
func (r *Registry) registerHost(h HostCaller) {
	for _, t := range hostTools(h, r) {
		r.hostTools = append(r.hostTools, t)
		r.Add(t)
	}
}

// SetWorkDir 设置当前会话的工作目录：本机命令默认在该目录执行，
// 本机文件工具的相对路径按该目录解析。传空串表示不指定。
func (r *Registry) SetWorkDir(dir string) { r.workDir.Store(strings.TrimSpace(dir)) }

// WorkDir 当前会话工作目录（未设置时为空串）。
func (r *Registry) WorkDir() string {
	if r == nil {
		return ""
	}
	if v, ok := r.workDir.Load().(string); ok {
		return v
	}
	return ""
}

// SetHostEnabled 控制桌面本机工具是否暴露给模型（关闭后从 Defs/Info 中移除）。
func (r *Registry) SetHostEnabled(enabled bool) {
	if len(r.hostTools) == 0 || enabled == r.hostEnabled {
		return
	}
	if enabled {
		for _, t := range r.hostTools {
			r.Add(t)
		}
	} else {
		r.removeKind(KindShell)
		r.removeKind(KindPC)
	}
	r.hostEnabled = enabled
}

// HasHostTools 报告本机工具（shell_exec）当前是否可用——
// 仅注册了本机工具且「本机能力」开关开启时为 true。
func (r *Registry) HasHostTools() bool {
	if r == nil {
		return false
	}
	_, ok := r.Get("shell_exec")
	return ok
}

// Add 注册一个工具（同名忽略）。
func (r *Registry) Add(t Tool) {
	if _, ok := r.byName[t.Name()]; ok {
		return
	}
	r.all = append(r.all, t)
	r.byName[t.Name()] = t
}

// Get 按名称查找工具。
func (r *Registry) Get(name string) (Tool, bool) {
	t, ok := r.byName[name]
	return t, ok
}

// ReadSandboxFile 读取沙箱文件内容，供前端「查看/下载产物」使用。
func (r *Registry) ReadSandboxFile(path string) (string, error) {
	if r.sb == nil {
		return "", fmt.Errorf("沙箱未初始化")
	}
	p, err := normalizePath(path)
	if err != nil {
		return "", err
	}
	r.sb.ensure()
	return r.sb.read(p)
}

// WriteSandboxFile 写入沙箱文件（覆盖旧内容前自动生成历史快照），供前端在线编辑使用。
func (r *Registry) WriteSandboxFile(path, content string) error {
	if r.sb == nil {
		return fmt.Errorf("沙箱未初始化")
	}
	p, err := normalizePath(path)
	if err != nil {
		return err
	}
	r.sb.ensure()
	return r.sb.write(p, content)
}

// SandboxVersion 单个历史快照的摘要信息。
type SandboxVersion struct {
	Index   int    `json:"index"`   // 快照位置，0 表示最近一次覆盖前的内容
	Size    int    `json:"size"`    // 内容字节数
	Preview string `json:"preview"` // 前 80 字预览
}

// SandboxEntry 沙箱文件树的单个条目（供前端全沙箱文件浏览器组树）。
type SandboxEntry struct {
	Path    string `json:"path"`                // 相对列出目录的相对路径（如 "docs/a.md"）
	IsDir   bool   `json:"isDir"`               // 是否目录
	Size    int    `json:"size,omitempty"`      // 文件内容字节数（目录无）
	Updated string `json:"updatedAt,omitempty"` // 最近更新时间（RFC3339，目录可能有）
}

// ListSandboxEntries 返回以 path 为根的全树扁平条目列表（含子目录全部内容）。
// path 为空时默认根目录；越界路径会被 normalizePath 钳制在沙箱根内。
func (r *Registry) ListSandboxEntries(path string) ([]SandboxEntry, error) {
	if r.sb == nil {
		return nil, fmt.Errorf("沙箱未初始化")
	}
	p := "/"
	if strings.TrimSpace(path) != "" {
		norm, err := normalizePath(path)
		if err != nil {
			return nil, err
		}
		p = norm
	}
	r.sb.ensure()
	return r.sb.ListEntries(p)
}

// SandboxMkdir 在沙箱中创建目录（可一次创建多级）。
// 与 fs_remove 不同：前端调用前已自行确认，无需再走确认回调。
func (r *Registry) SandboxMkdir(path string) error {
	if r.sb == nil {
		return fmt.Errorf("沙箱未初始化")
	}
	p, err := normalizePath(path)
	if err != nil {
		return err
	}
	if p == "/" {
		return nil
	}
	r.sb.ensure()
	return r.sb.mkdir(p)
}

// SandboxRemove 删除沙箱中的文件或目录（目录连同子项一起删除，历史快照同步清除）。
// 仅供前端在用户确认后调用；智能体侧删除走 fs_remove 工具（自带确认回调）。
func (r *Registry) SandboxRemove(path string) error {
	if r.sb == nil {
		return fmt.Errorf("沙箱未初始化")
	}
	p, err := normalizePath(path)
	if err != nil {
		return err
	}
	if p == "/" {
		return fmt.Errorf("不能删除根目录")
	}
	r.sb.ensure()
	return r.sb.remove(p)
}

// SandboxVersions 返回沙箱文件的历史快照摘要列表（最新在前）。
func (r *Registry) SandboxVersions(path string) ([]SandboxVersion, error) {
	if r.sb == nil {
		return nil, fmt.Errorf("沙箱未初始化")
	}
	p, err := normalizePath(path)
	if err != nil {
		return nil, err
	}
	r.sb.ensure()
	return r.sb.versionList(p), nil
}

// ReadSandboxVersion 读取沙箱文件指定历史快照的完整内容。
func (r *Registry) ReadSandboxVersion(path string, index int) (string, error) {
	if r.sb == nil {
		return "", fmt.Errorf("沙箱未初始化")
	}
	p, err := normalizePath(path)
	if err != nil {
		return "", err
	}
	r.sb.ensure()
	return r.sb.readVersion(p, index)
}

// RestoreSandboxVersion 把沙箱文件回滚到指定历史快照。
func (r *Registry) RestoreSandboxVersion(path string, index int) error {
	if r.sb == nil {
		return fmt.Errorf("沙箱未初始化")
	}
	p, err := normalizePath(path)
	if err != nil {
		return err
	}
	r.sb.ensure()
	return r.sb.restore(p, index)
}

// Defs 返回给模型使用的工具声明。
func (r *Registry) Defs() []llm.ToolDef {
	defs := make([]llm.ToolDef, 0, len(r.all))
	for _, t := range r.all {
		defs = append(defs, llm.FunctionTool(t.Name(), t.Description(), t.Schema()))
	}
	return defs
}

// Count 已注册工具数量。
func (r *Registry) Count() int { return len(r.all) }

// Info 工具元信息（供设置页展示技能/工具卡片）。
type Info struct {
	Name        string `json:"name"`
	Kind        Kind   `json:"kind"`
	Display     string `json:"display"`
	Description string `json:"description"`
}

// Info 返回全部工具的元信息。
func (r *Registry) Info() []Info {
	out := make([]Info, 0, len(r.all))
	for _, t := range r.all {
		out = append(out, Info{
			Name:        t.Name(),
			Kind:        t.Kind(),
			Display:     t.Display(),
			Description: t.Description(),
		})
	}
	return out
}

func (r *Registry) removeKind(k Kind) {
	kept := make([]Tool, 0, len(r.all))
	for _, t := range r.all {
		if t.Kind() == k {
			delete(r.byName, t.Name())
			continue
		}
		kept = append(kept, t)
	}
	r.all = kept
}

func argString(args map[string]any, key string) string {
	v, ok := args[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

func argInt(args map[string]any, key string, def int) int {
	switch v := args[key].(type) {
	case float64:
		return int(v)
	case int:
		return v
	case string:
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func clipText(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// SummarizeArgs 生成活动流里的一行参数摘要。
func SummarizeArgs(args map[string]any) string {
	parts := make([]string, 0, 2)
	for _, key := range []string{"command", "query", "expression", "text", "topic", "target", "fields", "path", "root", "name"} {
		if v := argString(args, key); v != "" {
			parts = append(parts, clipText(strings.Join(strings.Fields(v), " "), 60))
		}
	}
	return strings.Join(parts, " · ")
}
