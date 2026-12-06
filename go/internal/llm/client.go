package llm

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"tianling/agent/internal/jshttp"
)

// Client 面向 OpenAI 兼容协议的流式对话客户端。
type Client struct {
	cfg       Config
	stopCheck func() bool
}

// NewClient 创建客户端。
func NewClient(cfg Config) *Client {
	return &Client{cfg: cfg}
}

// SetStopCheck 设置中止检查函数：返回 true 时流式请求会提前结束。
func (c *Client) SetStopCheck(f func() bool) { c.stopCheck = f }

// Stopped 报告调用方是否已请求中止。
func (c *Client) Stopped() bool { return c.stopCheck != nil && c.stopCheck() }

// Config 返回当前配置。
func (c *Client) Config() Config { return c.cfg }

// SetConfig 更新配置。
func (c *Client) SetConfig(cfg Config) { c.cfg = cfg }

// StreamChat 发起流式对话，每收到增量文本回调 onDelta，返回完整回复与 token 用量。
// 用量优先取响应中的真实 usage；流式拿不到时按字符数估算（Estimated=true）。
func (c *Client) StreamChat(provider Provider, userReq ChatRequest, onDelta func(string)) (string, Usage, error) {
	out, _, usage, err := c.StreamChatTools(provider, userReq, onDelta)
	return out, usage, err
}

// Run 按路由决策发起流式请求，主通道失败时自动降级到另一提供方。
func (c *Client) Run(router *Router, prompt string, req ChatRequest, onDelta func(string)) (string, []ToolCall, error) {
	out, calls, _, err := c.RunWithUsage(router, prompt, req, onDelta)
	return out, calls, err
}

// RunWithUsage 与 Run 相同，但额外返回本次请求的 token 用量（走降级通道时为其用量）。
func (c *Client) RunWithUsage(router *Router, prompt string, req ChatRequest, onDelta func(string)) (string, []ToolCall, Usage, error) {
	dec := router.Decide(prompt, true, true)
	if dec.Provider == "" {
		return "", nil, Usage{}, fmt.Errorf("%s", dec.Reason)
	}
	req.Model = dec.Model
	out, calls, usage, err := c.StreamChatTools(dec.Provider, req, onDelta)
	if err == nil || c.Stopped() {
		return out, calls, usage, err
	}
	cfg := c.Config()
	fallback := ProviderCloud
	req.Model = cfg.CloudModel
	if dec.Provider == ProviderCloud {
		fallback = ProviderLocal
		req.Model = cfg.LocalModel
	}
	fbOut, fbCalls, fbUsage, fbErr := c.StreamChatTools(fallback, req, onDelta)
	if fbErr != nil {
		return out, nil, usage, fmt.Errorf("主通道(%s)与降级通道均失败: %v / %v", dec.Provider, err, fbErr)
	}
	return fbOut, fbCalls, fbUsage, nil
}

// StreamChatTools 发起流式对话，同时累积模型请求的工具调用，并解析 token 用量。
func (c *Client) StreamChatTools(provider Provider, userReq ChatRequest, onDelta func(string)) (string, []ToolCall, Usage, error) {
	if provider == ProviderCloud && c.cfg.CloudProvider == "claude" {
		return c.streamAnthropic(userReq, onDelta)
	}
	var url string
	var req ChatRequest
	switch provider {
	case ProviderCloud:
		if c.cfg.CloudAPIKey == "" {
			return "", nil, Usage{}, fmt.Errorf("未配置 DeepSeek API Key")
		}
		url = strings.TrimSuffix(c.cfg.CloudBaseURL, "/") + "/v1/chat/completions"
		req = userReq
	default:
		url = strings.TrimSuffix(c.cfg.LocalBaseURL, "/") + "/v1/chat/completions"
		req = userReq
	}
	req.Stream = true
	// include_usage：让 OpenAI 兼容服务（DeepSeek/Ollama 等）在最后一个 chunk 携带 usage；
	// 不支持的服务会忽略此字段，最终降级为字符估算。
	req.StreamOptions = &StreamOptions{IncludeUsage: true}

	body, err := json.Marshal(req)
	if err != nil {
		return "", nil, Usage{}, err
	}
	headers := map[string]string{"Content-Type": "application/json"}
	if provider == ProviderCloud {
		headers["Authorization"] = "Bearer " + c.cfg.CloudAPIKey
	}

	var sb strings.Builder
	var buf strings.Builder
	var usage Usage
	calls := map[int]*ToolCall{}
	var order []int
	feed := func(chunk []byte) {
		buf.Write(chunk)
		// 按 SSE 事件行切分，保留不完整尾部
		s := buf.String()
		for {
			idx := strings.Index(s, "\n")
			if idx < 0 {
				break
			}
			line := strings.TrimSpace(s[:idx])
			s = s[idx+1:]
			if line == "" || !strings.HasPrefix(line, "data:") {
				continue
			}
			payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if payload == "[DONE]" {
				continue
			}
			var ev streamEvent
			if json.Unmarshal([]byte(payload), &ev) != nil {
				continue
			}
			// include_usage 的最后一个 chunk 只有 usage、无 choices
			if u, ok := chunkUsage(&ev); ok {
				usage = u
			}
			if len(ev.Choices) == 0 {
				continue
			}
			d := ev.Choices[0].Delta
			if d.Content != "" {
				sb.WriteString(d.Content)
				if onDelta != nil {
					onDelta(d.Content)
				}
			}
			for _, tc := range d.ToolCalls {
				item := calls[tc.Index]
				if item == nil {
					item = &ToolCall{}
					calls[tc.Index] = item
					order = append(order, tc.Index)
				}
				if tc.ID != "" {
					item.ID = tc.ID
				}
				if tc.Type != "" {
					item.Type = tc.Type
				}
				item.Function.Name += tc.Function.Name
				item.Function.Arguments += tc.Function.Arguments
			}
		}
		buf.Reset()
		buf.WriteString(s)
	}
	err = jshttp.FetchStream(url, headers, body, feed, c.stopCheck)
	if err == nil && buf.Len() > 0 {
		// 流结束补一个换行，处理残留的最后一个完整事件行（部分服务不带结尾换行）
		feed([]byte("\n"))
	}

	outCalls := make([]ToolCall, 0, len(order))
	for _, i := range order {
		if tc := calls[i]; tc != nil {
			if tc.Type == "" {
				tc.Type = "function"
			}
			outCalls = append(outCalls, *tc)
		}
	}
	if err != nil {
		return sb.String(), outCalls, ensureUsage(usage, userReq.Messages, sb.String()), err
	}
	if sb.Len() == 0 && len(outCalls) == 0 {
		return "", nil, Usage{}, errors.New("模型未返回内容")
	}
	return sb.String(), outCalls, ensureUsage(usage, userReq.Messages, sb.String()), nil
}

// Embed 调用本地 Ollama 原生 embeddings 接口生成向量。
func (c *Client) Embed(model, text string) ([]float32, error) {
	url := strings.TrimSuffix(c.cfg.LocalBaseURL, "/") + "/api/embeddings"
	body, _ := json.Marshal(map[string]string{"model": model, "prompt": text})
	out, err := jshttp.PostJSON(url, map[string]string{"Content-Type": "application/json"}, body)
	if err != nil {
		return nil, err
	}
	var resp struct {
		Embedding []float32 `json:"embedding"`
	}
	if err := json.Unmarshal(out, &resp); err != nil {
		return nil, err
	}
	if len(resp.Embedding) == 0 {
		return nil, fmt.Errorf("向量为空")
	}
	return resp.Embedding, nil
}

// streamEvent OpenAI 兼容 SSE 事件（仅解析所需字段）。
type streamEvent struct {
	Usage   *wireUsage `json:"usage"`
	Choices []struct {
		Delta struct {
			Content   string `json:"content"`
			ToolCalls []struct {
				Index    int    `json:"index"`
				ID       string `json:"id"`
				Type     string `json:"type"`
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls"`
		} `json:"delta"`
	} `json:"choices"`
}

// wireUsage 兼容两种 usage 字段命名：OpenAI 兼容接口的
// prompt_tokens/completion_tokens 与 Ollama 原生的
// prompt_eval_count/eval_count。
type wireUsage struct {
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	PromptEvalCount  int64 `json:"prompt_eval_count"`
	EvalCount        int64 `json:"eval_count"`
}

// usage 把线上字段映射为 Usage（优先 OpenAI 命名，缺失时回退 Ollama 命名）。
func (w *wireUsage) usage() Usage {
	u := Usage{PromptTokens: w.PromptTokens, CompletionTokens: w.CompletionTokens}
	if u.PromptTokens <= 0 {
		u.PromptTokens = w.PromptEvalCount
	}
	if u.CompletionTokens <= 0 {
		u.CompletionTokens = w.EvalCount
	}
	return u
}

// chunkUsage 提取流式事件中的 usage；无有效数字时返回 false。
func chunkUsage(ev *streamEvent) (Usage, bool) {
	if ev == nil || ev.Usage == nil {
		return Usage{}, false
	}
	u := ev.Usage.usage()
	if u.PromptTokens <= 0 && u.CompletionTokens <= 0 {
		return Usage{}, false
	}
	return u, true
}
