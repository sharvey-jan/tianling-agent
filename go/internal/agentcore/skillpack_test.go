package agentcore

import (
	"strings"
	"testing"

	"tianling/agent/internal/llm"
)

func TestSkillPackBlockEmpty(t *testing.T) {
	if got := skillPackBlock(nil); got != "" {
		t.Fatalf("无技能包应返回空串，got %q", got)
	}
	if got := skillPackBlock([]SkillPack{{Name: "  ", Prompt: "x"}, {Name: "x", Prompt: ""}}); got != "" {
		t.Fatalf("名称或 prompt 为空的包应被跳过，got %q", got)
	}
}

func TestSkillPackBlockInjectsNameDescPrompt(t *testing.T) {
	packs := []SkillPack{
		{Name: "周报生成器", Description: "整理规范周报", Prompt: "输出固定四节：总结/进展/风险/计划"},
		{Name: "SQL 生成器", Description: "生成 SQL", Prompt: strings.Repeat("长", 2000)},
	}
	got := skillPackBlock(packs)
	for _, want := range []string{"【可用技能包】", "周报生成器", "整理规范周报", "总结/进展/风险/计划", "SQL 生成器"} {
		if !strings.Contains(got, want) {
			t.Fatalf("注入段落应包含 %q，got %q", want, got[:min(120, len(got))])
		}
	}
	// 超长 prompt 应被截断到 maxPackPrompt + 省略号
	if strings.Contains(got, strings.Repeat("长", 1500)) {
		t.Fatal("超长 prompt 应被截断")
	}
}

func TestCountPacksAndNames(t *testing.T) {
	packs := []SkillPack{
		{Name: "A", Prompt: "p"},
		{Name: "B", Prompt: " "},
		{Name: " ", Prompt: "p"},
		{Name: "C", Description: "d", Prompt: "p"},
	}
	if got := countPacks(packs); got != 2 {
		t.Fatalf("countPacks = %d, want 2", got)
	}
	if got := packNames(packs); got != "A、C" {
		t.Fatalf("packNames = %q, want %q", got, "A、C")
	}
}

func TestSystemPromptWithPacks(t *testing.T) {
	a := New(llm.NewClient(llm.Config{}), nil, nil, nil)
	base := a.systemPrompt(nil, nil, nil)
	if strings.Contains(base, "可用技能包") {
		t.Fatal("无技能包时系统提示词不应包含技能包段落")
	}
	packs := []SkillPack{{Name: "会议纪要整理", Description: "整理纪要", Prompt: "输出议题/结论/待办"}}
	got := a.systemPrompt(nil, packs, nil)
	if !strings.HasPrefix(got, ragHeaderFor(a.hasHost.Load(), a.hasHost.Load())) {
		t.Fatal("技能包注入不应破坏原有的头部规则")
	}
	if !strings.Contains(got, "会议纪要整理") || !strings.Contains(got, "待办") {
		t.Fatalf("系统提示词应包含技能包内容，got %q", got)
	}
}
