package tool

import "testing"

// recordingHost 记录主进程收到的操作与参数。
type recordingHost struct {
	op   string
	args map[string]any
}

func (h *recordingHost) Call(op string, args map[string]any) (string, error) {
	h.op = op
	h.args = args
	return "ok", nil
}

// runHostTool 执行一个本机工具并返回主进程实际收到的参数。
func runHostTool(t *testing.T, r *Registry, name string, args map[string]any) map[string]any {
	t.Helper()
	tl, ok := r.Get(name)
	if !ok {
		t.Fatalf("工具 %s 未注册", name)
	}
	if _, err := tl.Run(args); err != nil {
		t.Fatalf("执行 %s 失败：%v", name, err)
	}
	return r.opts.Host.(*recordingHost).args
}

func TestWorkDirDefaultsForHostTools(t *testing.T) {
	const dir = `F:\proj`
	r := NewRegistry(Options{Host: &recordingHost{}})
	r.SetWorkDir(dir)
	if r.WorkDir() != dir {
		t.Fatalf("工作目录应记录为 %q，got %q", dir, r.WorkDir())
	}

	cases := []struct {
		name string
		tool string
		args map[string]any
		key  string
		want string
	}{
		{"命令默认在工作目录执行", "shell_exec", map[string]any{"command": "dir"}, "cwd", dir},
		{"命令显式指定目录时不覆盖", "shell_exec", map[string]any{"command": "dir", "cwd": `C:\other`}, "cwd", `C:\other`},
		{"列目录缺省路径取工作目录", "pc_list_dir", map[string]any{}, "path", dir},
		{"读文件相对路径按工作目录解析", "pc_read_file", map[string]any{"path": `src\main.go`}, "path", `F:\proj\src\main.go`},
		{"写文件相对路径按工作目录解析", "pc_write_file", map[string]any{"path": "out/a.txt", "content": "x"}, "path", `F:\proj\out/a.txt`},
		{"搜索缺省根目录取工作目录", "pc_search_files", map[string]any{"query": "TODO"}, "root", dir},
		{"搜索相对根目录按工作目录解析", "pc_search_files", map[string]any{"query": "TODO", "root": "docs"}, "root", `F:\proj\docs`},
		{"绝对路径原样保留", "pc_read_file", map[string]any{"path": `D:\x\y.txt`}, "path", `D:\x\y.txt`},
		{"读文件路径为空时保持为空", "pc_read_file", map[string]any{}, "path", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := runHostTool(t, r, c.tool, c.args)
			if got[c.key] != c.want {
				t.Fatalf("%s 应为 %q，got %v", c.key, c.want, got[c.key])
			}
		})
	}
}

func TestWorkDirUnsetKeepsArgs(t *testing.T) {
	r := NewRegistry(Options{Host: &recordingHost{}})
	args := map[string]any{"command": "dir"}
	got := runHostTool(t, r, "shell_exec", args)
	if _, ok := got["cwd"]; ok {
		t.Fatalf("未设置工作目录时不应补 cwd，got %v", got)
	}
	if len(args) != 1 {
		t.Fatalf("原始参数不应被改写，got %v", args)
	}
}

func TestWorkDirDoesNotMutateArgs(t *testing.T) {
	r := NewRegistry(Options{Host: &recordingHost{}})
	r.SetWorkDir("/home/me/proj")
	args := map[string]any{"path": "a/b.txt"}
	got := runHostTool(t, r, "pc_read_file", args)
	if got["path"] != "/home/me/proj/a/b.txt" {
		t.Fatalf("POSIX 工作目录下相对路径应按目录解析，got %v", got["path"])
	}
	if args["path"] != "a/b.txt" {
		t.Fatalf("原始参数不应被改写，got %v", args)
	}
}

func TestIsAbsPath(t *testing.T) {
	for _, p := range []string{`C:\x`, "c:/x", `\\server\share`, "/etc/hosts"} {
		if !isAbsPath(p) {
			t.Fatalf("%q 应判定为绝对路径", p)
		}
	}
	for _, p := range []string{"", "src/main.go", `src\main.go`, "./a"} {
		if isAbsPath(p) {
			t.Fatalf("%q 应判定为相对路径", p)
		}
	}
}
