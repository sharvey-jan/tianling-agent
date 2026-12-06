package llm

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestEstimateTokensMixed(t *testing.T) {
	if n := EstimateTokens(""); n != 0 {
		t.Fatalf("空文本应为 0，got %d", n)
	}
	// 中文 ≈1.5 字符/token：15 个汉字 → 10
	zh := strings.Repeat("天", 15)
	if n := EstimateTokens(zh); n != 10 {
		t.Fatalf("15 个汉字应估算为 10 tokens，got %d", n)
	}
	// 英文 ≈4 字符/token：40 个字母 → 10
	en := strings.Repeat("a", 40)
	if n := EstimateTokens(en); n != 10 {
		t.Fatalf("40 个英文字符应估算为 10 tokens，got %d", n)
	}
	// 混合文本：中文越多估算越高
	mixed := EstimateTokens("你好世界 hello world")
	if mixed <= 0 {
		t.Fatalf("混合文本应大于 0，got %d", mixed)
	}
	// 内容越长估算越多
	if EstimateTokens(strings.Repeat("长文本内容", 100)) <= EstimateTokens("短文本") {
		t.Fatal("更长的文本应估算出更多 token")
	}
}

func TestEstimateUsageMarksEstimated(t *testing.T) {
	msgs := []Message{{Role: "user", Content: "你好，帮我总结一下这份报告"}}
	u := EstimateUsage(msgs, "好的，以下是总结内容。")
	if !u.Estimated {
		t.Fatal("估算结果应标记 Estimated")
	}
	if u.PromptTokens <= 0 || u.CompletionTokens <= 0 {
		t.Fatalf("输入/输出 token 均应大于 0，got %+v", u)
	}
}

func TestEnsureUsageKeepsRealValues(t *testing.T) {
	msgs := []Message{{Role: "user", Content: strings.Repeat("很长的问题", 500)}}
	real := Usage{PromptTokens: 1234, CompletionTokens: 567}
	got := ensureUsage(real, msgs, strings.Repeat("答案", 500))
	if got.PromptTokens != 1234 || got.CompletionTokens != 567 || got.Estimated {
		t.Fatalf("真实 usage 不应被估算覆盖，got %+v", got)
	}
}

func TestEnsureUsageFillsMissingSide(t *testing.T) {
	msgs := []Message{{Role: "user", Content: strings.Repeat("问题", 300)}}
	got := ensureUsage(Usage{PromptTokens: 400}, msgs, strings.Repeat("答", 300))
	if got.PromptTokens != 400 {
		t.Fatalf("已有的一侧应保留，got %d", got.PromptTokens)
	}
	if got.CompletionTokens <= 0 || !got.Estimated {
		t.Fatalf("缺失的一侧应估算并标记，got %+v", got)
	}
}

func TestChunkUsageOpenAIIncludeUsage(t *testing.T) {
	// include_usage 时最后一个 chunk 只有 usage、choices 为空
	line := `{"id":"x","choices":[],"usage":{"prompt_tokens":120,"completion_tokens":45}}`
	var ev streamEvent
	if err := json.Unmarshal([]byte(line), &ev); err != nil {
		t.Fatal(err)
	}
	u, ok := chunkUsage(&ev)
	if !ok || u.PromptTokens != 120 || u.CompletionTokens != 45 || u.Estimated {
		t.Fatalf("应解析出真实 usage，got %+v ok=%v", u, ok)
	}
}

func TestChunkUsageOllamaFieldNames(t *testing.T) {
	line := `{"choices":[],"usage":{"prompt_eval_count":33,"eval_count":77}}`
	var ev streamEvent
	if err := json.Unmarshal([]byte(line), &ev); err != nil {
		t.Fatal(err)
	}
	u, ok := chunkUsage(&ev)
	if !ok || u.PromptTokens != 33 || u.CompletionTokens != 77 {
		t.Fatalf("应回退解析 Ollama 字段命名，got %+v ok=%v", u, ok)
	}
}

func TestChunkUsageAbsent(t *testing.T) {
	var ev streamEvent
	if err := json.Unmarshal([]byte(`{"choices":[{"delta":{"content":"hi"}}]}`), &ev); err != nil {
		t.Fatal(err)
	}
	if _, ok := chunkUsage(&ev); ok {
		t.Fatal("普通增量 chunk 不应带 usage")
	}
	if err := json.Unmarshal([]byte(`{"choices":[],"usage":{"prompt_tokens":0}}`), &ev); err != nil {
		t.Fatal(err)
	}
	if _, ok := chunkUsage(&ev); ok {
		t.Fatal("全零 usage 应视为无效")
	}
}

func TestAnthropicUsageFromEvents(t *testing.T) {
	var cur Usage
	start := []byte(`{"type":"message_start","message":{"usage":{"input_tokens":25,"output_tokens":1}}}`)
	var ev anthEvent
	if err := json.Unmarshal(start, &ev); err != nil {
		t.Fatal(err)
	}
	applyAnthropicUsage(&ev, &cur)
	if cur.PromptTokens != 25 {
		t.Fatalf("message_start 应解析 input_tokens，got %+v", cur)
	}

	delta := []byte(`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":150}}`)
	if err := json.Unmarshal(delta, &ev); err != nil {
		t.Fatal(err)
	}
	applyAnthropicUsage(&ev, &cur)
	if cur.PromptTokens != 25 || cur.CompletionTokens != 150 {
		t.Fatalf("message_delta 应解析累计 output_tokens，got %+v", cur)
	}

	// 无 usage 的事件不影响结果
	other := []byte(`{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}`)
	if err := json.Unmarshal(other, &ev); err != nil {
		t.Fatal(err)
	}
	applyAnthropicUsage(&ev, &cur)
	if cur.PromptTokens != 25 || cur.CompletionTokens != 150 {
		t.Fatalf("普通事件不应改动 usage，got %+v", cur)
	}
}

func TestUsageAddAccumulates(t *testing.T) {
	var total Usage
	total.Add(Usage{PromptTokens: 10, CompletionTokens: 20})
	total.Add(Usage{PromptTokens: 5, CompletionTokens: 6, Estimated: true})
	if total.PromptTokens != 15 || total.CompletionTokens != 26 {
		t.Fatalf("累加结果错误，got %+v", total)
	}
	if !total.Estimated {
		t.Fatal("任一部分为估算值时结果应标记 Estimated")
	}
	if total.Total() != 41 {
		t.Fatalf("Total 应为 41，got %d", total.Total())
	}
}

func TestChatRequestCarriesStreamOptions(t *testing.T) {
	req := ChatRequest{Model: "deepseek-chat", Stream: true, StreamOptions: &StreamOptions{IncludeUsage: true}}
	b, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	opts, ok := out["stream_options"].(map[string]any)
	if !ok || opts["include_usage"] != true {
		t.Fatalf("stream_options.include_usage 应随请求发送，got %v", out["stream_options"])
	}
	// 未设置时不输出该字段
	b2, _ := json.Marshal(ChatRequest{Model: "m", Stream: true})
	if strings.Contains(string(b2), "stream_options") {
		t.Fatalf("未设置 StreamOptions 时不应输出字段，got %s", b2)
	}
}
