package tool

import (
	"fmt"
	"strings"
)

// 桌面本机工具：命令执行与真实文件系统读写、查找。
// 具体执行与审批在 Electron 主进程完成；Go 侧只负责声明与参数传递。
// 浏览器环境 Options.Host 为 nil，这些工具不会被注册。

type hostTool struct {
	host    HostCaller
	reg     *Registry
	op      string
	name    string
	desc    string
	schema  string
	kind    Kind
	display string
}

func (t *hostTool) Name() string        { return t.name }
func (t *hostTool) Description() string { return t.desc }
func (t *hostTool) Schema() string      { return t.schema }
func (t *hostTool) Kind() Kind          { return t.kind }
func (t *hostTool) Display() string     { return t.display }

func (t *hostTool) Run(args map[string]any) (string, error) {
	if t.host == nil {
		return "", fmt.Errorf("本机能力仅在桌面客户端可用")
	}
	return t.host.Call(t.op, applyWorkDir(t.reg.WorkDir(), t.op, args))
}

// applyWorkDir 按会话工作目录补全本机工具参数：命令默认在该目录执行；
// 文件路径为相对路径（或缺省）时按该目录解析，绝对路径原样保留。
// 审批流程不受影响，补全后的参数照常交给主进程裁决。
func applyWorkDir(dir, op string, args map[string]any) map[string]any {
	if dir == "" {
		return args
	}
	out := make(map[string]any, len(args)+1)
	for k, v := range args {
		out[k] = v
	}
	switch op {
	case "command":
		if strings.TrimSpace(argString(out, "cwd")) == "" {
			out["cwd"] = dir
		}
	case "list":
		out["path"] = workDirPath(dir, argString(out, "path"), true)
	case "read", "write":
		out["path"] = workDirPath(dir, argString(out, "path"), false)
	case "search":
		out["root"] = workDirPath(dir, argString(out, "root"), true)
	}
	return out
}

// workDirPath 相对路径按工作目录补全；绝对路径原样返回；
// 路径为空时，defToDir 为真则取工作目录本身（列目录 / 搜索），否则保持为空交由主进程报错。
func workDirPath(dir, p string, defToDir bool) string {
	p = strings.TrimSpace(p)
	if p == "" {
		if defToDir {
			return dir
		}
		return p
	}
	if isAbsPath(p) {
		return p
	}
	sep := "/"
	if strings.ContainsRune(dir, '\\') || (len(dir) >= 2 && dir[1] == ':') {
		sep = "\\"
	}
	return strings.TrimRight(dir, `/\`) + sep + strings.TrimLeft(p, `/\`)
}

// isAbsPath 判断是否为绝对路径（兼容 Windows 盘符 / UNC 与 POSIX 根路径）。
func isAbsPath(p string) bool {
	if p == "" {
		return false
	}
	if p[0] == '/' || p[0] == '\\' {
		return true
	}
	return len(p) >= 2 && p[1] == ':'
}

func hostTools(h HostCaller, reg *Registry) []Tool {
	return []Tool{
		&hostTool{
			host: h,
			reg:  reg,
			op:   "command",
			name: "shell_exec",
			desc: "在用户本机执行 Shell 命令并返回输出（Windows 为 PowerShell/CMD，macOS/Linux 为 sh）。" +
				"仅在用户开启「本机能力」后可用；「需审批」模式下执行前会请求用户确认，「完全控制」模式下直接执行；命令需要明确、可复现，避免交互式或长时间运行的程序。",
			schema: `{"type":"object","properties":{` +
				`"command":{"type":"string","description":"要执行的命令，例如 Get-ChildItem C:\\\\"} ,` +
				`"shell":{"type":"string","enum":["powershell","cmd"],"description":"解释器，默认 powershell"},` +
				`"cwd":{"type":"string","description":"工作目录（可选，绝对路径）"},` +
				`"timeoutMs":{"type":"integer","description":"超时毫秒，默认 30000，最大 120000"}} ,` +
				`"required":["command"]}`,
			kind:    KindShell,
			display: "本机命令",
		},
		&hostTool{
			host: h,
			reg:  reg,
			op:   "list",
			name: "pc_list_dir",
			desc: "列出 Windows 本机真实目录内容（支持任意磁盘路径）。仅在用户开启「本机能力」后可用；" +
				"「需审批」模式下会请求用户确认。只读，不会修改文件。",
			schema: `{"type":"object","properties":{` +
				`"path":{"type":"string","description":"绝对目录路径，例如 C:\\\\Users"},` +
				`"depth":{"type":"integer","description":"递归深度 1-3，默认 1"}} ,` +
				`"required":["path"]}`,
			kind:    KindPC,
			display: "本机目录",
		},
		&hostTool{
			host: h,
			reg:  reg,
			op:   "read",
			name: "pc_read_file",
			desc: "读取 Windows 本机真实文本文件（最大 1MB，二进制不支持）。仅在用户开启「本机能力」后可用；" +
				"「需审批」模式下会请求用户确认。",
			schema: `{"type":"object","properties":{` +
				`"path":{"type":"string","description":"文件绝对路径"},` +
				`"maxBytes":{"type":"integer","description":"最多读取字节数，默认 204800"}} ,` +
				`"required":["path"]}`,
			kind:    KindPC,
			display: "读取本机文件",
		},
		&hostTool{
			host: h,
			reg:  reg,
			op:   "write",
			name: "pc_write_file",
			desc: "向 Windows 本机写入文本文件（覆盖，最大 5MB）。仅在用户开启「本机能力」后可用；" +
				"「需审批」模式下会请求用户确认，「完全控制」模式下直接写入。",
			schema: `{"type":"object","properties":{` +
				`"path":{"type":"string","description":"文件绝对路径"},` +
				`"content":{"type":"string","description":"要写入的文本内容"},` +
				`"createDirs":{"type":"boolean","description":"是否自动创建父目录，默认 false"}} ,` +
				`"required":["path","content"]}`,
			kind:    KindPC,
			display: "写入本机文件",
		},
		&hostTool{
			host: h,
			reg:  reg,
			op:   "search",
			name: "pc_search_files",
			desc: "在 Windows 本机目录下按文件名或文件内容搜索（最多 5000 个文件 / 200 条结果）。" +
				"仅在用户开启「本机能力」后可用；「需审批」模式下会请求用户确认。",
			schema: `{"type":"object","properties":{` +
				`"root":{"type":"string","description":"搜索根目录绝对路径"},` +
				`"query":{"type":"string","description":"关键词（文件名或内容片段）"},` +
				`"mode":{"type":"string","enum":["name","content"],"description":"搜索方式，默认 content"},` +
				`"glob":{"type":"string","description":"可选文件名通配，如 *.go 或 *.md"},` +
				`"limit":{"type":"integer","description":"最多返回条数，默认 50，最大 200"}} ,` +
				`"required":["root","query"]}`,
			kind:    KindPC,
			display: "搜索本机文件",
		},
	}
}
