package tool

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"tianling/agent/internal/store"
)

// 沙箱文件系统：智能体可在浏览器内创建 / 读写 / 规划文件目录，
// 内容以 JSON 形式持久化在 IndexedDB，与外部文件系统隔离。

const (
	keySandbox         = "sandbox:fs"
	keySandboxVersions = "sandbox:versions"
	maxVersions        = 10 // 每个文件保留的历史快照上限
)

type fsEntry struct {
	Dir     bool   `json:"dir,omitempty"`
	Content string `json:"content,omitempty"`
	Updated string `json:"updated,omitempty"`
}

type sandbox struct {
	// mu 保护 files/versions/loaded：编排侧工具执行由 toolMu 串行，
	// 但 JS 桥（前端文件浏览器）可能与工具执行并发调用同一 sandbox。
	mu       sync.Mutex
	st       store.Storage
	confirm  func(action, detail string) bool
	files    map[string]fsEntry
	versions map[string][]string // path → 旧内容快照（新在前，旧在后）
	loaded   bool
}

func newSandbox(st store.Storage, confirm func(action, detail string) bool) *sandbox {
	return &sandbox{st: st, confirm: confirm, versions: map[string][]string{}}
}

func (s *sandbox) ensure() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLocked()
}

// ensureLocked 要求调用方已持有 s.mu。
func (s *sandbox) ensureLocked() {
	if s.loaded {
		return
	}
	s.loaded = true
	s.files = map[string]fsEntry{"/": {Dir: true}}
	s.versions = map[string][]string{}
	if s.st == nil {
		return
	}
	if raw, err := s.st.Get(keySandbox); err == nil && len(raw) > 0 {
		var data map[string]fsEntry
		if json.Unmarshal(raw, &data) == nil && data != nil {
			s.files = data
			s.files["/"] = fsEntry{Dir: true}
		}
	}
	if raw, err := s.st.Get(keySandboxVersions); err == nil && len(raw) > 0 {
		var data map[string][]string
		if json.Unmarshal(raw, &data) == nil && data != nil {
			s.versions = data
		}
	}
}

func (s *sandbox) persist() {
	if s.st == nil {
		return
	}
	if raw, err := json.Marshal(s.files); err == nil {
		_ = s.st.Set(keySandbox, raw)
	}
	if raw, err := json.Marshal(s.versions); err == nil {
		_ = s.st.Set(keySandboxVersions, raw)
	}
}

// pushVersion 在覆盖写入前把旧内容压入快照列表（最新在前），超出上限丢弃最旧的。
func (s *sandbox) pushVersion(path, old string) {
	next := make([]string, 0, len(s.versions[path])+1)
	next = append(next, old)
	next = append(next, s.versions[path]...)
	if len(next) > maxVersions {
		next = next[:maxVersions]
	}
	s.versions[path] = next
}

// normalizePath 规范化沙箱路径，禁止跳出根目录。
func normalizePath(p string) (string, error) {
	p = strings.TrimSpace(p)
	if p == "" {
		return "", fmt.Errorf("路径不能为空")
	}
	parts := strings.Split(p, "/")
	clean := make([]string, 0, len(parts))
	for _, part := range parts {
		switch part {
		case "", ".":
			continue
		case "..":
			if len(clean) > 0 {
				clean = clean[:len(clean)-1]
			}
		default:
			clean = append(clean, part)
		}
	}
	if len(clean) == 0 {
		return "/", nil
	}
	return "/" + strings.Join(clean, "/"), nil
}

func parentPath(p string) string {
	if p == "/" {
		return "/"
	}
	i := strings.LastIndex(p, "/")
	if i <= 0 {
		return "/"
	}
	return p[:i]
}

func (s *sandbox) mkdirAll(path string) error {
	if path == "/" {
		return nil
	}
	cur := ""
	for _, part := range strings.Split(strings.TrimPrefix(path, "/"), "/") {
		cur += "/" + part
		if e, ok := s.files[cur]; ok {
			if !e.Dir {
				return fmt.Errorf("%s 已存在且不是目录", cur)
			}
			continue
		}
		s.files[cur] = fsEntry{Dir: true, Updated: time.Now().Format(time.RFC3339)}
	}
	return nil
}

func (s *sandbox) write(path, content string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.writeLocked(path, content)
}

// writeLocked 要求调用方已持有 s.mu。
func (s *sandbox) writeLocked(path, content string) error {
	if path == "/" {
		return fmt.Errorf("不能写入根目录")
	}
	if e, ok := s.files[path]; ok && e.Dir {
		return fmt.Errorf("%s 是目录，不能写入", path)
	}
	if err := s.mkdirAll(parentPath(path)); err != nil {
		return err
	}
	// 覆盖已有文件前，把旧内容压入版本快照（新文件首次写不压快照）
	if e, ok := s.files[path]; ok && !e.Dir {
		s.pushVersion(path, e.Content)
	}
	s.files[path] = fsEntry{Content: content, Updated: time.Now().Format(time.RFC3339)}
	s.persist()
	return nil
}

// versionList 返回指定路径的历史快照摘要（最新在前，index 为列表位置，
// 0 表示最近一次覆盖前的内容）。
func (s *sandbox) versionList(path string) []SandboxVersion {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.versions[path]
	out := make([]SandboxVersion, 0, len(list))
	for i, c := range list {
		out = append(out, SandboxVersion{Index: i, Size: len(c), Preview: clipText(c, 80)})
	}
	return out
}

// readVersion 读取指定历史快照的完整内容。
func (s *sandbox) readVersion(path string, index int) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readVersionLocked(path, index)
}

// readVersionLocked 要求调用方已持有 s.mu。
func (s *sandbox) readVersionLocked(path string, index int) (string, error) {
	list := s.versions[path]
	if index < 0 || index >= len(list) {
		return "", fmt.Errorf("版本不存在（%s 共有 %d 个历史快照）", path, len(list))
	}
	return list[index], nil
}

// restore 把文件回滚到指定历史版本：等价于用该版本内容调用 write，
// 因此回滚前的当前内容也会被压入快照。
func (s *sandbox) restore(path string, index int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	content, err := s.readVersionLocked(path, index)
	if err != nil {
		return err
	}
	return s.writeLocked(path, content)
}

func (s *sandbox) mkdir(path string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.mkdirAll(path); err != nil {
		return err
	}
	s.persist()
	return nil
}

func (s *sandbox) read(path string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if path == "/" {
		return "", fmt.Errorf("/ 是目录，请使用 fs_list")
	}
	e, ok := s.files[path]
	if !ok {
		return "", fmt.Errorf("%s 不存在，可先用 fs_list 查看现有文件", path)
	}
	if e.Dir {
		return "", fmt.Errorf("%s 是目录，请使用 fs_list", path)
	}
	return e.Content, nil
}

func (s *sandbox) remove(path string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if path == "/" {
		return fmt.Errorf("不能删除根目录")
	}
	if _, ok := s.files[path]; !ok {
		return fmt.Errorf("%s 不存在", path)
	}
	prefix := path + "/"
	for k := range s.files {
		if k == path || strings.HasPrefix(k, prefix) {
			delete(s.files, k)
			delete(s.versions, k) // 文件删除时同步清除其历史快照
		}
	}
	s.persist()
	return nil
}

func sizeLabel(n int) string {
	if n < 1024 {
		return fmt.Sprintf("%d B", n)
	}
	return fmt.Sprintf("%.1f KB", float64(n)/1024)
}

func (s *sandbox) list(path string, depth int) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if depth <= 0 {
		depth = 2
	}
	if depth > 6 {
		depth = 6
	}
	if path == "/" {
		// 根目录
	} else if e, ok := s.files[path]; !ok {
		return "", fmt.Errorf("%s 不存在", path)
	} else if !e.Dir {
		return "", fmt.Errorf("%s 是文件，请使用 fs_read", path)
	}

	prefix := path
	if prefix != "/" {
		prefix += "/"
	}
	keys := make([]string, 0, len(s.files))
	for k := range s.files {
		if k == path || strings.HasPrefix(k, prefix) {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)

	var sb strings.Builder
	for _, k := range keys {
		if k == path {
			continue
		}
		rel := strings.TrimPrefix(k, prefix)
		level := strings.Count(rel, "/") + 1
		if level > depth {
			continue
		}
		e := s.files[k]
		name := rel
		if i := strings.LastIndex(rel, "/"); i >= 0 {
			name = rel[i+1:]
		}
		indent := strings.Repeat("  ", level-1)
		if e.Dir {
			fmt.Fprintf(&sb, "%s- %s/\n", indent, name)
		} else {
			fmt.Fprintf(&sb, "%s- %s (%s)\n", indent, name, sizeLabel(len([]byte(e.Content))))
		}
	}
	if sb.Len() == 0 {
		return fmt.Sprintf("%s 下暂无内容", path), nil
	}
	return fmt.Sprintf("%s 目录结构：\n%s", path, sb.String()), nil
}

// ListEntries 返回以 path 为根的全树扁平条目列表（含子目录全部内容），
// Path 为相对该目录的相对路径；供前端文件浏览器自行组树。
func (s *sandbox) ListEntries(path string) ([]SandboxEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if path == "/" {
		// 根目录
	} else if e, ok := s.files[path]; !ok {
		return nil, fmt.Errorf("%s 不存在", path)
	} else if !e.Dir {
		return nil, fmt.Errorf("%s 是文件，无法作为目录列出", path)
	}

	prefix := path
	if prefix != "/" {
		prefix += "/"
	}
	keys := make([]string, 0, len(s.files))
	for k := range s.files {
		if k == path || strings.HasPrefix(k, prefix) {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)

	entries := make([]SandboxEntry, 0, len(keys))
	for _, k := range keys {
		if k == path {
			continue
		}
		e := s.files[k]
		entries = append(entries, SandboxEntry{
			Path:    strings.TrimPrefix(k, prefix),
			IsDir:   e.Dir,
			Size:    len(e.Content),
			Updated: e.Updated,
		})
	}
	return entries, nil
}

// ---- 工具 ----

func (r *Registry) registerSandbox() {
	sb := newSandbox(r.opts.Storage, r.opts.Confirm)
	r.sb = sb
	r.Add(&fsListTool{sb: sb})
	r.Add(&fsReadTool{sb: sb})
	r.Add(&fsWriteTool{sb: sb})
	r.Add(&fsMkdirTool{sb: sb})
	r.Add(&fsRemoveTool{sb: sb})
}

type fsListTool struct{ sb *sandbox }

func (*fsListTool) Name() string { return "fs_list" }
func (*fsListTool) Description() string {
	return "查看沙箱目录结构（支持指定深度），用于规划文件目录或确认已有文件"
}
func (*fsListTool) Schema() string {
	return `{"type":"object","properties":{"path":{"type":"string","description":"目录路径，默认 /"},"depth":{"type":"integer","description":"展示层级，默认 2"}}}`
}
func (*fsListTool) Kind() Kind      { return KindFile }
func (*fsListTool) Display() string { return "查看目录" }

func (t *fsListTool) Run(args map[string]any) (string, error) {
	path := "/"
	if v := strings.TrimSpace(argString(args, "path")); v != "" {
		p, err := normalizePath(v)
		if err != nil {
			return "", err
		}
		path = p
	}
	t.sb.ensure()
	return t.sb.list(path, argInt(args, "depth", 2))
}

type fsReadTool struct{ sb *sandbox }

func (*fsReadTool) Name() string        { return "fs_read" }
func (*fsReadTool) Description() string { return "读取沙箱中的文件内容" }
func (*fsReadTool) Schema() string {
	return `{"type":"object","properties":{"path":{"type":"string","description":"文件路径，如 /reports/summary.md"}},"required":["path"]}`
}
func (*fsReadTool) Kind() Kind      { return KindFile }
func (*fsReadTool) Display() string { return "读取文件" }

func (t *fsReadTool) Run(args map[string]any) (string, error) {
	path, err := normalizePath(argString(args, "path"))
	if err != nil {
		return "", err
	}
	t.sb.ensure()
	return t.sb.read(path)
}

type fsWriteTool struct{ sb *sandbox }

func (*fsWriteTool) Name() string { return "fs_write" }
func (*fsWriteTool) Description() string {
	return "在沙箱中创建或覆盖文件（自动创建父目录），适合保存报告、草稿、结构化数据"
}
func (*fsWriteTool) Schema() string {
	return `{"type":"object","properties":{"path":{"type":"string","description":"文件路径，如 /reports/summary.md"},"content":{"type":"string","description":"文件内容"}},"required":["path","content"]}`
}
func (*fsWriteTool) Kind() Kind      { return KindFile }
func (*fsWriteTool) Display() string { return "写入文件" }

func (t *fsWriteTool) Run(args map[string]any) (string, error) {
	path, err := normalizePath(argString(args, "path"))
	if err != nil {
		return "", err
	}
	content := argString(args, "content")
	t.sb.ensure()
	if err := t.sb.write(path, content); err != nil {
		return "", err
	}
	return fmt.Sprintf("已写入 %s（%d 字）", path, len([]rune(content))), nil
}

type fsMkdirTool struct{ sb *sandbox }

func (*fsMkdirTool) Name() string { return "fs_mkdir" }
func (*fsMkdirTool) Description() string {
	return "在沙箱中创建目录（可一次创建多级），用于规划文件目录结构"
}
func (*fsMkdirTool) Schema() string {
	return `{"type":"object","properties":{"path":{"type":"string","description":"目录路径，如 /projects/2026"}},"required":["path"]}`
}
func (*fsMkdirTool) Kind() Kind      { return KindFile }
func (*fsMkdirTool) Display() string { return "创建目录" }

func (t *fsMkdirTool) Run(args map[string]any) (string, error) {
	path, err := normalizePath(argString(args, "path"))
	if err != nil {
		return "", err
	}
	if path == "/" {
		return "根目录已存在", nil
	}
	t.sb.ensure()
	if err := t.sb.mkdir(path); err != nil {
		return "", err
	}
	return "已创建目录 " + path, nil
}

type fsRemoveTool struct{ sb *sandbox }

func (*fsRemoveTool) Name() string { return "fs_remove" }
func (*fsRemoveTool) Description() string {
	return "删除沙箱中的文件或目录（目录会连同子项一起删除），用于清理草稿"
}
func (*fsRemoveTool) Schema() string {
	return `{"type":"object","properties":{"path":{"type":"string","description":"要删除的路径"}},"required":["path"]}`
}
func (*fsRemoveTool) Kind() Kind      { return KindFile }
func (*fsRemoveTool) Display() string { return "删除文件" }

func (t *fsRemoveTool) Run(args map[string]any) (string, error) {
	path, err := normalizePath(argString(args, "path"))
	if err != nil {
		return "", err
	}
	if t.sb.confirm != nil && !t.sb.confirm("删除沙箱文件", path) {
		return "用户拒绝删除 " + path + "，操作已取消", nil
	}
	t.sb.ensure()
	if err := t.sb.remove(path); err != nil {
		return "", err
	}
	return "已删除 " + path, nil
}
