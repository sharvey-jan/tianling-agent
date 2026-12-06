package llm

import (
	"math"
	"unicode"
)

// Usage 一次模型调用的 token 用量统计。
type Usage struct {
	PromptTokens     int64 `json:"prompt_tokens"`     // 输入 token
	CompletionTokens int64 `json:"completion_tokens"` // 输出 token
	// Estimated 为 true 表示流式链路未返回真实 usage，按字符数估算
	Estimated bool `json:"estimated,omitempty"`
}

// Total 总 token 数。
func (u Usage) Total() int64 { return u.PromptTokens + u.CompletionTokens }

// Add 累加另一条用量（任一部分为估算值则结果标记为估算）。
func (u *Usage) Add(o Usage) {
	u.PromptTokens += o.PromptTokens
	u.CompletionTokens += o.CompletionTokens
	if o.Estimated {
		u.Estimated = true
	}
}

// EstimateTokens 简单 token 估算器：中文等 CJK 字符约 1.5 字符/token，
// 其余字符（英文、数字、符号、空白）约 4 字符/token。
func EstimateTokens(text string) int64 {
	if text == "" {
		return 0
	}
	var cjk, other float64
	for _, r := range text {
		if isCJK(r) {
			cjk++
		} else {
			other++
		}
	}
	t := cjk/1.5 + other/4
	if t < 1 {
		t = 1
	}
	return int64(math.Round(t))
}

// EstimateUsage 估算一轮对话的 token 用量（输入消息 + 输出文本），标记为估算值。
func EstimateUsage(msgs []Message, answer string) Usage {
	var u Usage
	for _, m := range msgs {
		u.PromptTokens += EstimateTokens(m.Content)
		for _, tc := range m.ToolCalls {
			u.PromptTokens += EstimateTokens(tc.Function.Name + tc.Function.Arguments)
		}
	}
	u.CompletionTokens = EstimateTokens(answer)
	u.Estimated = true
	return u
}

// ensureUsage 补齐真实 usage：缺失的一侧按字符估算，并标记 Estimated。
// 流式拿不到 usage 时不应报错，降级为估算值。
func ensureUsage(u Usage, msgs []Message, answer string) Usage {
	if u.PromptTokens > 0 && u.CompletionTokens > 0 {
		return u
	}
	est := EstimateUsage(msgs, answer)
	if u.PromptTokens <= 0 {
		u.PromptTokens = est.PromptTokens
	}
	if u.CompletionTokens <= 0 {
		u.CompletionTokens = est.CompletionTokens
	}
	u.Estimated = true
	return u
}

// isCJK 判断是否中文/日文/韩文等 CJK 字符（含全角标点）。
func isCJK(r rune) bool {
	if unicode.Is(unicode.Han, r) ||
		unicode.Is(unicode.Hiragana, r) ||
		unicode.Is(unicode.Katakana, r) ||
		unicode.Is(unicode.Hangul, r) {
		return true
	}
	switch {
	case r >= 0x3000 && r <= 0x303F: // CJK 标点符号
		return true
	case r >= 0xFF00 && r <= 0xFFEF: // 全角形式
		return true
	}
	return false
}
