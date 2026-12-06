//go:build !js
// +build !js

package tool

import (
	"fmt"
	"strings"
	"testing"

	"tianling/agent/internal/store"
)

func TestNormalizePathBasics(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{in: "", wantErr: true},
		{in: "  ", wantErr: true},
		{in: "a/b/c", want: "/a/b/c"},
		{in: "/a/./b", want: "/a/b"},
		{in: "a//b", want: "/a/b"},
		{in: "a/b/..", want: "/a"},
		{in: "a/../..", want: "/"},
		{in: "../../etc/passwd", want: "/etc/passwd"}, // 越界段被丢弃，结果仍锁定在根内
	}
	for _, c := range cases {
		got, err := normalizePath(c.in)
		if c.wantErr {
			if err == nil {
				t.Errorf("normalizePath(%q) 应返回错误", c.in)
			}
			continue
		}
		if err != nil {
			t.Errorf("normalizePath(%q) 意外错误: %v", c.in, err)
			continue
		}
		if got != c.want {
			t.Errorf("normalizePath(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestParentPath(t *testing.T) {
	if got := parentPath("/a/b"); got != "/a" {
		t.Fatalf("parentPath(/a/b) = %q", got)
	}
	if got := parentPath("/a"); got != "/" {
		t.Fatalf("parentPath(/a) = %q", got)
	}
	if got := parentPath("/"); got != "/" {
		t.Fatalf("parentPath(/) = %q", got)
	}
}

// fs_remove 必须在用户确认后才执行；拒绝时文件保留。
func TestFsRemoveRespectsConfirm(t *testing.T) {
	newSb := func(ok bool) (*sandbox, *fsRemoveTool) {
		sb := newSandbox(store.NewMemoryStorage(), func(action, detail string) bool {
			if action == "" || detail == "" {
				t.Fatalf("确认回调应带操作名与详情")
			}
			return ok
		})
		sb.ensure()
		if err := sb.write("/a.txt", "hi"); err != nil {
			t.Fatal(err)
		}
		return sb, &fsRemoveTool{sb: sb}
	}

	// 拒绝删除：返回取消说明，文件仍在
	sb, tool := newSb(false)
	out, err := tool.Run(map[string]any{"path": "/a.txt"})
	if err != nil {
		t.Fatalf("拒绝删除不应返回错误: %v", err)
	}
	if !strings.Contains(out, "取消") {
		t.Fatalf("应提示操作取消，got %q", out)
	}
	if _, err := sb.read("/a.txt"); err != nil {
		t.Fatalf("文件应仍存在，读取失败: %v", err)
	}

	// 同意删除：文件被移除
	sb, tool = newSb(true)
	if _, err := tool.Run(map[string]any{"path": "/a.txt"}); err != nil {
		t.Fatalf("确认删除失败: %v", err)
	}
	if _, err := sb.read("/a.txt"); err == nil {
		t.Fatal("文件应已被删除")
	}
}

// 版本历史：覆盖写入压快照、读取、回滚、上限裁剪与删除清理。
func TestSandboxVersionHistory(t *testing.T) {
	sb := newSandbox(store.NewMemoryStorage(), nil)
	sb.ensure()

	// 新文件首次写不产生快照
	if err := sb.write("/v.txt", "v1"); err != nil {
		t.Fatal(err)
	}
	if vs := sb.versionList("/v.txt"); len(vs) != 0 {
		t.Fatalf("首次写入不应产生快照，got %d", len(vs))
	}

	// 再次写入：旧内容 v1 进入快照，index 0 指向最近一次覆盖前的内容
	if err := sb.write("/v.txt", "v2"); err != nil {
		t.Fatal(err)
	}
	vs := sb.versionList("/v.txt")
	if len(vs) != 1 {
		t.Fatalf("第二次写入后应有 1 条快照，got %d", len(vs))
	}
	if vs[0].Index != 0 || vs[0].Size != len("v1") || vs[0].Preview != "v1" {
		t.Fatalf("快照摘要不符: %+v", vs[0])
	}
	if got, err := sb.readVersion("/v.txt", 0); err != nil || got != "v1" {
		t.Fatalf("readVersion(/v.txt, 0) = %q, %v; want v1", got, err)
	}
	if _, err := sb.readVersion("/v.txt", 1); err == nil {
		t.Fatal("越界版本号应返回错误")
	}

	// 回滚到快照 0：当前内容变回 v1，且回滚前的 v2 被压入快照（共 2 条）
	if err := sb.restore("/v.txt", 0); err != nil {
		t.Fatal(err)
	}
	if cur, err := sb.read("/v.txt"); err != nil || cur != "v1" {
		t.Fatalf("回滚后当前内容 = %q, %v; want v1", cur, err)
	}
	if vs := sb.versionList("/v.txt"); len(vs) != 2 {
		t.Fatalf("回滚后应有 2 条快照，got %d", len(vs))
	} else if got, _ := sb.readVersion("/v.txt", 0); got != "v2" {
		t.Fatalf("最新快照应为回滚前的 v2，got %q", got)
	}

	// 快照上限 10：11 次覆盖写入后应恰好保留 10 条，最旧的被丢弃
	for i := 0; i < 11; i++ {
		if err := sb.write("/c.txt", fmt.Sprintf("c%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	vs = sb.versionList("/c.txt")
	if len(vs) != maxVersions {
		t.Fatalf("11 次覆盖写入后应保留 %d 条快照，got %d", maxVersions, len(vs))
	}
	if got, err := sb.readVersion("/c.txt", 0); err != nil || got != "c9" {
		t.Fatalf("最新快照 = %q, %v; want c9", got, err)
	}
	if got, err := sb.readVersion("/c.txt", maxVersions-1); err != nil || got != "c0" {
		t.Fatalf("最旧快照 = %q, %v; want c0", got, err)
	}

	// 删除文件时历史快照一并清除
	if err := sb.remove("/c.txt"); err != nil {
		t.Fatal(err)
	}
	if vs := sb.versionList("/c.txt"); len(vs) != 0 {
		t.Fatalf("删除文件后应清除快照，got %d", len(vs))
	}
}

// 版本快照与文件内容一起持久化，重新加载后仍可读取。
func TestSandboxVersionsPersisted(t *testing.T) {
	st := store.NewMemoryStorage()
	sb := newSandbox(st, nil)
	sb.ensure()
	if err := sb.write("/p.txt", "a"); err != nil {
		t.Fatal(err)
	}
	if err := sb.write("/p.txt", "b"); err != nil {
		t.Fatal(err)
	}

	sb2 := newSandbox(st, nil)
	sb2.ensure()
	if got, err := sb2.readVersion("/p.txt", 0); err != nil || got != "a" {
		t.Fatalf("重新加载后应读到快照 a，got %q, %v", got, err)
	}
	if cur, err := sb2.read("/p.txt"); err != nil || cur != "b" {
		t.Fatalf("重新加载后当前内容 = %q, %v; want b", cur, err)
	}
}

// ListEntries：全树扁平列出、相对路径与结构化字段、删除后消失、非法路径拒绝。
func TestSandboxListEntries(t *testing.T) {
	st := store.NewMemoryStorage()
	sb := newSandbox(st, nil)
	sb.ensure()
	if err := sb.mkdir("/docs"); err != nil {
		t.Fatal(err)
	}
	if err := sb.write("/docs/a.md", "hello"); err != nil {
		t.Fatal(err)
	}
	if err := sb.write("/b.txt", "x"); err != nil {
		t.Fatal(err)
	}

	// 根目录：返回全树扁平条目，目录在前按路径排序（Go 侧按路径字典序）
	entries, err := sb.ListEntries("/")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Fatalf("根目录应列出 3 条（docs、docs/a.md、b.txt），got %d: %+v", len(entries), entries)
	}
	byPath := map[string]SandboxEntry{}
	for _, e := range entries {
		byPath[e.Path] = e
	}
	if e := byPath["docs"]; !e.IsDir {
		t.Fatalf("docs 应为目录条目: %+v", e)
	}
	if e := byPath["docs/a.md"]; e.IsDir || e.Size != len("hello") || e.Updated == "" {
		t.Fatalf("docs/a.md 条目不符（isDir=%v size=%d updated=%q）", e.IsDir, e.Size, e.Updated)
	}
	if e := byPath["b.txt"]; e.IsDir || e.Size != len("x") {
		t.Fatalf("b.txt 条目不符: %+v", e)
	}

	// 子目录：相对路径以该目录为基准，不含自身
	sub, err := sb.ListEntries("/docs")
	if err != nil {
		t.Fatal(err)
	}
	if len(sub) != 1 || sub[0].Path != "a.md" || sub[0].IsDir {
		t.Fatalf("/docs 应仅含相对条目 a.md，got %+v", sub)
	}

	// 删除目录后子项一并消失
	if err := sb.remove("/docs"); err != nil {
		t.Fatal(err)
	}
	entries, err = sb.ListEntries("/")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Path == "docs" || e.Path == "docs/a.md" {
			t.Fatalf("删除 /docs 后不应再出现 %s", e.Path)
		}
	}
	if len(entries) != 1 {
		t.Fatalf("删除后应仅剩 b.txt，got %d: %+v", len(entries), entries)
	}

	// 不存在的路径 / 文件路径拒绝列出
	if _, err := sb.ListEntries("/nope"); err == nil {
		t.Fatal("不存在的路径应返回错误")
	}
	if _, err := sb.ListEntries("/b.txt"); err == nil {
		t.Fatal("文件路径应返回错误")
	}

	// 越界路径：.. 段被 normalizePath 钳制在根内，读不到沙箱外内容
	reg := NewRegistry(Options{Storage: st})
	if _, err := reg.ListSandboxEntries("../../etc/passwd"); err == nil {
		t.Fatal("越界路径规范化后 /etc/passwd 不存在，应返回错误")
	}
	// Registry 封装：空路径默认根目录
	if entries, err := reg.ListSandboxEntries(""); err != nil || len(entries) != 1 {
		t.Fatalf("Registry 空路径应默认列出根目录，got %v, %v", entries, err)
	}
}
