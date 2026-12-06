package agentcore

import (
	"strings"
	"testing"

	"tianling/agent/internal/llm"
	"tianling/agent/internal/rag"
)

func TestPluginDevSystemPromptContainsSpec(t *testing.T) {
	got := pluginDevSystemPrompt()
	for _, want := range []string{
		"插件开发助手",
		"【插件能力边界】",
		"manifest 结构",
		"permissions",
		"contributes",
		"navPages",
		"composerActions",
		"messageActions",
		"window.tianlingPlugin",
		"chat.send",
		"【action 类型】",
		"【输出要求】",
		"user. 开头",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("插件开发提示词应包含 %q，got %q", want, got[:min(120, len(got))])
		}
	}
}

func TestSystemPromptForModePlugin(t *testing.T) {
	hits := []rag.Hit{{Doc: "kb.md", Chunk: rag.Chunk{Text: "知识库片段"}}}
	packs := []SkillPack{{Name: "周报", Description: "整理周报", Prompt: "输出四节"}}
	memories := []string{"用户偏好简洁"}

	got := systemPromptForMode(modePlugin, hits, packs, memories)
	if got != pluginDevSystemPrompt() {
		t.Fatal("插件开发模式应使用专用提示词")
	}
	// 插件开发场景忽略知识库、技能包与长期记忆，也绝不能残留默认办公助手文案
	for _, unwanted := range []string{FullName, "【参考上下文】", "【可用技能包】", "【用户长期记忆】", "知识库片段"} {
		if strings.Contains(got, unwanted) {
			t.Fatalf("插件开发提示词不应包含 %q", unwanted)
		}
	}

	// 非插件模式行为不变
	normal := systemPromptForMode("", hits, packs, memories)
	if normal != systemPrompt(hits, packs, memories) {
		t.Fatal("空 mode 应保持默认办公助手提示词")
	}
	if !strings.Contains(normal, FullName) {
		t.Fatal("默认模式应包含办公助手文案")
	}
}

func TestBuildMessagesPluginMode(t *testing.T) {
	history := []llm.Message{
		{Role: "user", Content: "帮我做个番茄钟"},
		{Role: "assistant", Content: "好的"},
	}
	msgs := buildMessages(pluginDevSystemPrompt(), history, "再加个提示音", []string{"data:image/png;base64,x"})
	if len(msgs) != len(history)+2 {
		t.Fatalf("消息数应为历史+2，got %d", len(msgs))
	}
	if msgs[0].Role != "system" {
		t.Fatalf("首条消息应为 system，got %q", msgs[0].Role)
	}
	if msgs[0].Content != pluginDevSystemPrompt() {
		t.Fatal("首条 system 应为插件开发专用提示词")
	}
	if strings.Contains(msgs[0].Content, FullName) {
		t.Fatal("插件开发模式不应包含默认办公助手文案")
	}
	if msgs[1].Content != history[0].Content || msgs[2].Content != history[1].Content {
		t.Fatal("历史对话应保持不变")
	}
	last := msgs[len(msgs)-1]
	if last.Role != "user" || last.Content != "再加个提示音" || len(last.Images) != 1 {
		t.Fatalf("末条应为携带图片的当前输入，got %+v", last)
	}
}
