package llm

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"tianling/agent/internal/jshttp"
)

// parseDataURL 从 dataURL（data:image/png;base64,xxx）中拆出媒体类型与 base64 数据。
func parseDataURL(s string) (string, string) {
	const prefix = "data:"
	if !strings.HasPrefix(s, prefix) {
		return "", ""
	}
	rest := s[len(prefix):]
	semi := strings.Index(rest, ";base64,")
	if semi < 0 {
		return "", ""
	}
	return rest[:semi], rest[semi+len(";base64,"):]
}

// streamAnthropic 调用 Anthropic Messages API（Claude），把 OpenAI 风格的消息
// 与工具声明转换为 Anthropic 协议，并流式解析文本与 tool_use 增量。
// usage 来自 message_start（input_tokens）与 message_delta（output_tokens）。
func (c *Client) streamAnthropic(req ChatRequest, onDelta func(string)) (string, []ToolCall, Usage, error) {
	if c.cfg.CloudAPIKey == "" {
		return "", nil, Usage{}, fmt.Errorf("未配置 Claude API Key")
	}

	type anthMessage struct {
		Role    string           `json:"role"`
		Content []map[string]any `json:"content"`
	}

	system := ""
	msgs := make([]anthMessage, 0, len(req.Messages))
	for _, m := range req.Messages {
		switch m.Role {
		case "system":
			if system != "" {
				system += "\n\n"
			}
			system += m.Content
		case "assistant":
			blocks := make([]map[string]any, 0, 1+len(m.ToolCalls))
			if m.Content != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": m.Content})
			}
			for _, tc := range m.ToolCalls {
				var input any = map[string]any{}
				if s := strings.TrimSpace(tc.Function.Arguments); s != "" {
					_ = json.Unmarshal([]byte(s), &input)
				}
				blocks = append(blocks, map[string]any{
					"type": "tool_use", "id": tc.ID, "name": tc.Function.Name, "input": input,
				})
			}
			if len(blocks) == 0 {
				blocks = append(blocks, map[string]any{"type": "text", "text": ""})
			}
			msgs = append(msgs, anthMessage{Role: "assistant", Content: blocks})
		case "tool":
			msgs = append(msgs, anthMessage{Role: "user", Content: []map[string]any{{
				"type": "tool_result", "tool_use_id": m.ToolCallID, "content": m.Content,
			}}})
		default:
			blocks := make([]map[string]any, 0, 1+len(m.Images))
			for _, img := range m.Images {
				mediaType, data := parseDataURL(img)
				if data == "" {
					continue
				}
				blocks = append(blocks, map[string]any{
					"type":   "image",
					"source": map[string]string{"type": "base64", "media_type": mediaType, "data": data},
				})
			}
			blocks = append(blocks, map[string]any{"type": "text", "text": m.Content})
			msgs = append(msgs, anthMessage{Role: "user", Content: blocks})
		}
	}

	temp := req.Temperature
	if temp > 1 {
		temp = 1
	}
	if temp < 0 {
		temp = 0
	}
	body := map[string]any{
		"model":       c.cfg.CloudModel,
		"max_tokens":  4096,
		"messages":    msgs,
		"stream":      true,
		"temperature": temp,
	}
	if system != "" {
		body["system"] = system
	}
	if len(req.Tools) > 0 {
		tools := make([]map[string]any, 0, len(req.Tools))
		for _, t := range req.Tools {
			var schema any = map[string]any{"type": "object", "properties": map[string]any{}}
			if len(t.Function.Parameters) > 0 {
				_ = json.Unmarshal(t.Function.Parameters, &schema)
			}
			tools = append(tools, map[string]any{
				"name": t.Function.Name, "description": t.Function.Description, "input_schema": schema,
			})
		}
		body["tools"] = tools
	}

	raw, err := json.Marshal(body)
	if err != nil {
		return "", nil, Usage{}, err
	}
	url := strings.TrimSuffix(c.cfg.CloudBaseURL, "/") + "/v1/messages"
	headers := map[string]string{
		"Content-Type":      "application/json",
		"x-api-key":         c.cfg.CloudAPIKey,
		"anthropic-version": "2023-06-01",
		// 浏览器直连 Anthropic 需要显式声明
		"anthropic-dangerous-direct-browser-access": "true",
	}

	type pendingTool struct {
		id   string
		name string
		args strings.Builder
	}
	tools := map[int]*pendingTool{}
	var order []int
	var text strings.Builder
	var buf strings.Builder
	var usage Usage

	feed := func(chunk []byte) {
		buf.Write(chunk)
		s := buf.String()
		for {
			idx := strings.Index(s, "\n")
			if idx < 0 {
				break
			}
			line := strings.TrimSpace(s[:idx])
			s = s[idx+1:]
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if payload == "" || payload == "[DONE]" {
				continue
			}
			var ev anthEvent
			if json.Unmarshal([]byte(payload), &ev) != nil {
				continue
			}
			applyAnthropicUsage(&ev, &usage)
			switch ev.Type {
			case "content_block_start":
				if ev.ContentBlock.Type == "tool_use" {
					tools[ev.Index] = &pendingTool{id: ev.ContentBlock.ID, name: ev.ContentBlock.Name}
					order = append(order, ev.Index)
				}
			case "content_block_delta":
				if ev.Delta.Type == "text_delta" && ev.Delta.Text != "" {
					text.WriteString(ev.Delta.Text)
					if onDelta != nil {
						onDelta(ev.Delta.Text)
					}
				}
				if ev.Delta.Type == "input_json_delta" {
					if p := tools[ev.Index]; p != nil {
						p.args.WriteString(ev.Delta.PartialJSON)
					}
				}
			case "error":
				if ev.Error.Message != "" {
					text.WriteString("")
				}
			}
		}
		buf.Reset()
		buf.WriteString(s)
	}

	err = jshttp.FetchStream(url, headers, raw, feed, c.stopCheck)
	if err == nil && buf.Len() > 0 {
		// 流结束补一个换行，处理残留的最后一个完整事件行
		feed([]byte("\n"))
	}
	if err != nil {
		return text.String(), nil, ensureUsage(usage, req.Messages, text.String()), err
	}

	calls := make([]ToolCall, 0, len(order))
	for _, i := range order {
		p := tools[i]
		if p == nil {
			continue
		}
		args := p.args.String()
		if strings.TrimSpace(args) == "" {
			args = "{}"
		}
		var call ToolCall
		call.ID = p.id
		call.Type = "function"
		call.Function.Name = p.name
		call.Function.Arguments = args
		calls = append(calls, call)
	}
	if text.Len() == 0 && len(calls) == 0 {
		return "", nil, Usage{}, errors.New("模型未返回内容")
	}
	return text.String(), calls, ensureUsage(usage, req.Messages, text.String()), nil
}

// anthEvent Anthropic SSE 事件（仅解析所需字段）。
type anthEvent struct {
	Type  string `json:"type"`
	Index int    `json:"index"`
	Error struct {
		Message string `json:"message"`
	} `json:"error"`
	ContentBlock struct {
		Type string `json:"type"`
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"content_block"`
	// message_start 事件中 message.usage 携带输入 token
	Message struct {
		Usage struct {
			InputTokens int64 `json:"input_tokens"`
		} `json:"usage"`
	} `json:"message"`
	// message_delta 事件顶层 usage 携带累计输出 token
	Usage *struct {
		OutputTokens int64 `json:"output_tokens"`
	} `json:"usage"`
	Delta struct {
		Type        string `json:"type"`
		Text        string `json:"text"`
		PartialJSON string `json:"partial_json"`
	} `json:"delta"`
}

// applyAnthropicUsage 从事件中提取 usage 增量并更新 cur：
// message_start 给出 input_tokens，message_delta 顶层 usage 给出累计 output_tokens。
func applyAnthropicUsage(ev *anthEvent, cur *Usage) {
	switch ev.Type {
	case "message_start":
		if n := ev.Message.Usage.InputTokens; n > 0 {
			cur.PromptTokens = n
		}
	case "message_delta":
		if ev.Usage != nil && ev.Usage.OutputTokens > 0 {
			cur.CompletionTokens = ev.Usage.OutputTokens
		}
	}
}
