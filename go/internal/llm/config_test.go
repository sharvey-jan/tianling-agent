package llm

import (
	"encoding/json"
	"testing"
)

func TestMessageMarshalPlain(t *testing.T) {
	m := Message{Role: "user", Content: "你好"}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	if c, ok := out["content"].(string); !ok || c != "你好" {
		t.Fatalf("纯文本消息 content 应为字符串，got %v", out["content"])
	}
	if _, has := out["tool_calls"]; has {
		t.Fatal("无工具调用时不应输出 tool_calls")
	}
}

func TestMessageMarshalWithImages(t *testing.T) {
	m := Message{Role: "user", Content: "看图", Images: []string{"data:image/png;base64,AAAA"}}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	var out struct {
		Role    string `json:"role"`
		Content []struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			ImageURL *struct {
				URL string `json:"url"`
			} `json:"image_url"`
		} `json:"content"`
		ToolCalls []any `json:"tool_calls"`
	}
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	if out.Role != "user" || len(out.Content) != 2 {
		t.Fatalf("带图消息应展开为文本+图片两段，got %+v", out.Content)
	}
	if out.Content[0].Type != "text" || out.Content[0].Text != "看图" {
		t.Fatalf("第一段应为文本，got %+v", out.Content[0])
	}
	if out.Content[1].Type != "image_url" || out.Content[1].ImageURL == nil ||
		out.Content[1].ImageURL.URL != "data:image/png;base64,AAAA" {
		t.Fatalf("第二段应为 image_url，got %+v", out.Content[1])
	}
	if out.ToolCalls != nil {
		t.Fatal("带图消息不应输出 tool_calls")
	}
}

func TestParseDataURL(t *testing.T) {
	media, data := parseDataURL("data:image/jpeg;base64,SGVsbG8=")
	if media != "image/jpeg" || data != "SGVsbG8=" {
		t.Fatalf("got %q %q", media, data)
	}
	if m, d := parseDataURL("https://example.com/a.png"); m != "" || d != "" {
		t.Fatalf("非 dataURL 应返回空，got %q %q", m, d)
	}
}
