package agentcore

import (
	"strings"
	"testing"

	"tianling/agent/internal/llm"
)

func TestMemoryBlockEmpty(t *testing.T) {
	if got := memoryBlock(nil); got != "" {
		t.Fatalf("无记忆应返回空串，got %q", got)
	}
	if got := memoryBlock([]string{}); got != "" {
		t.Fatalf("空列表应返回空串，got %q", got)
	}
	if got := memoryBlock([]string{"", "   ", "\n\t"}); got != "" {
		t.Fatalf("全空白条目应返回空串，got %q", got)
	}
}

func TestMemoryBlockJoinsOneLineEach(t *testing.T) {
	got := memoryBlock([]string{"用户偏好简洁的中文回复", "正在开发 Go WASM 智能体\n负责前端与内核联调"})
	for _, want := range []string{"【用户长期记忆】", "用户偏好简洁的中文回复"} {
		if !strings.Contains(got, want) {
			t.Fatalf("注入段落应包含 %q，got %q", want, got)
		}
	}
	// 每条一行：条目内的换行与连续空白应压平
	if !strings.Contains(got, "- 正在开发 Go WASM 智能体 负责前端与内核联调") {
		t.Fatalf("多行条目应压成一行，got %q", got)
	}
	// 两条记忆各占一行（共 2 个条目行）
	if n := strings.Count(got, "\n- "); n != 2 {
		t.Fatalf("应有 2 个条目行，got %d：%q", n, got)
	}
}

func TestMemoryBlockSkipsBlankEntries(t *testing.T) {
	got := memoryBlock([]string{"", "  ", "有效记忆"})
	if !strings.Contains(got, "- 有效记忆") {
		t.Fatalf("应跳过空白条目并保留有效条目，got %q", got)
	}
	if n := strings.Count(got, "\n- "); n != 1 {
		t.Fatalf("应只有 1 个条目行，got %d：%q", n, got)
	}
}

func TestMemoryBlockTruncatesLongItem(t *testing.T) {
	got := memoryBlock([]string{strings.Repeat("长", 500)})
	// 单条超长应截断到 maxMemoryItem + 省略号
	if strings.Contains(got, strings.Repeat("长", maxMemoryItem+1)) {
		t.Fatal("单条记忆应被截断")
	}
	if !strings.HasSuffix(got, "…") {
		t.Fatalf("截断后应以省略号结尾，got %q", got)
	}
}

func TestMemoryBlockTruncatesTotal(t *testing.T) {
	// 100 条 × 100 字符：注入总长不得超过 maxMemoryTotal（用「字」计数以避开头部说明里的「记」）
	items := make([]string, 0, 100)
	for i := 0; i < 100; i++ {
		items = append(items, strings.Repeat("字", 100))
	}
	got := memoryBlock(items)
	// 超出预算的条目应整体停止注入，而不是半条塞入：恰好装下 maxMemoryTotal/100 条
	if lines := strings.Count(got, "\n- "); lines != maxMemoryTotal/100 {
		t.Fatalf("应注入 %d 条整行，实际 %d 条", maxMemoryTotal/100, lines)
	}
	// 记忆正文总量恰好等于预算上限
	if n := strings.Count(got, "字"); n != maxMemoryTotal {
		t.Fatalf("注入的记忆正文应恰好 %d 字符，实际 %d", maxMemoryTotal, n)
	}
}

func TestSystemPromptWithMemories(t *testing.T) {
	a := New(llm.NewClient(llm.Config{}), nil, nil, nil)
	base := a.systemPrompt(nil, nil, nil)
	if strings.Contains(base, "用户长期记忆") {
		t.Fatal("无记忆时系统提示词不应包含长期记忆段落")
	}
	got := a.systemPrompt(nil, nil, []string{"用户名是小张，偏好 Markdown 输出"})
	if !strings.HasPrefix(got, ragHeaderFor(a.hasHost.Load(), a.hasHost.Load())) {
		t.Fatal("记忆注入不应破坏原有的头部规则")
	}
	if !strings.Contains(got, "小张") || !strings.Contains(got, "Markdown") {
		t.Fatalf("系统提示词应包含记忆内容，got %q", got)
	}
}
