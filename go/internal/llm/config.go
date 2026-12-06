// Package llm 提供统一的推理适配层：OpenAI 兼容协议的流式客户端、
// 端云双提供商（本地 Ollama / 云端 DeepSeek）与智能路由。
package llm

import "encoding/json"

// Provider 推理提供方。
type Provider string

const (
	ProviderLocal Provider = "ollama"   // 本地 Ollama
	ProviderCloud Provider = "deepseek" // 云端 DeepSeek
)

// RouteMode 路由模式：auto 智能路由 / local 全本地 / cloud 全云端。
type RouteMode string

const (
	RouteAuto  RouteMode = "auto"
	RouteLocal RouteMode = "local"
	RouteCloud RouteMode = "cloud"
)

// Config 全局推理配置，持久化于浏览器本地存储。
type Config struct {
	LocalBaseURL string `json:"localBaseUrl"` // 如 /api/ollama（经开发服务器代理）
	LocalModel   string `json:"localModel"`   // 如 qwen2.5:7b
	// CloudProvider 在线推理厂家：deepseek|openai|claude|qwen|glm|moonshot|minimax|mimo|custom
	CloudProvider string `json:"cloudProvider"`
	CloudBaseURL  string `json:"cloudBaseUrl"` // 如 /api/deepseek
	CloudModel    string `json:"cloudModel"`   // 如 deepseek-chat
	CloudAPIKey   string `json:"cloudApiKey"`
	EmbedModel    string `json:"embedModel"` // 本地向量模型，如 nomic-embed-text
	RouteMode     string `json:"routeMode"`  // auto | local | cloud
	// SearchProvider 网络搜索：deepseek（DeepSeek 联网搜索）| bing（网页代理）
	SearchProvider string `json:"searchProvider"`
	// SearchBaseURL Bing 搜索代理地址（同源路径），如 /api/search
	SearchBaseURL string `json:"searchBaseUrl"`
	// SearchAPIKey DeepSeek 联网搜索专用 Key；为空且在线推理为 DeepSeek 时复用其 Key
	SearchAPIKey string `json:"searchApiKey"`
	// MCPServers MCP 服务列表（JSON 数组），如 [{"name":"demo","url":"https://..."}]
	MCPServers  string  `json:"mcpServers"`
	Temperature float64 `json:"temperature"`
}

// DefaultConfig 返回默认配置。
func DefaultConfig() Config {
	return Config{
		LocalBaseURL:   "/api/ollama",
		LocalModel:     "qwen2.5:7b",
		CloudProvider:  "deepseek",
		CloudBaseURL:   "/api/deepseek",
		CloudModel:     "deepseek-chat",
		EmbedModel:     "nomic-embed-text",
		RouteMode:      string(RouteAuto),
		SearchProvider: "deepseek",
		SearchBaseURL:  "/api/search",
		Temperature:    0.7,
	}
}

// MergeConfig 将 JSON 配置合并到默认配置上（缺省字段保留默认值）。
func MergeConfig(data []byte) Config {
	cfg := DefaultConfig()
	var in Config
	if err := json.Unmarshal(data, &in); err == nil {
		if in.LocalBaseURL != "" {
			cfg.LocalBaseURL = in.LocalBaseURL
		}
		if in.LocalModel != "" {
			cfg.LocalModel = in.LocalModel
		}
		if in.CloudProvider != "" {
			cfg.CloudProvider = in.CloudProvider
		}
		if in.CloudBaseURL != "" {
			cfg.CloudBaseURL = in.CloudBaseURL
		}
		if in.CloudModel != "" {
			cfg.CloudModel = in.CloudModel
		}
		if in.CloudAPIKey != "" {
			cfg.CloudAPIKey = in.CloudAPIKey
		}
		if in.EmbedModel != "" {
			cfg.EmbedModel = in.EmbedModel
		}
		if in.SearchProvider == "deepseek" || in.SearchProvider == "bing" {
			cfg.SearchProvider = in.SearchProvider
		}
		if in.SearchBaseURL != "" {
			cfg.SearchBaseURL = in.SearchBaseURL
		}
		if in.SearchAPIKey != "" {
			cfg.SearchAPIKey = in.SearchAPIKey
		}
		if in.MCPServers != "" {
			cfg.MCPServers = in.MCPServers
		}
		if in.RouteMode == string(RouteAuto) || in.RouteMode == string(RouteLocal) || in.RouteMode == string(RouteCloud) {
			cfg.RouteMode = in.RouteMode
		}
		if in.Temperature > 0 && in.Temperature < 2 {
			cfg.Temperature = in.Temperature
		}
	}
	return cfg
}

// Message 一条对话消息。
type Message struct {
	Role       string     `json:"role"`
	Content    string     `json:"content"`
	Images     []string   `json:"images,omitempty"` // dataURL（data:image/png;base64,…）
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

// MarshalJSON 多模态消息：带图片时按 OpenAI 协议把 content 展开为
// 文本 + image_url 分段数组；纯文本消息保持字符串形式。
func (m Message) MarshalJSON() ([]byte, error) {
	type alias struct {
		Role       string     `json:"role"`
		Content    string     `json:"content"`
		ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
		ToolCallID string     `json:"tool_call_id,omitempty"`
	}
	if len(m.Images) == 0 {
		return json.Marshal(alias{m.Role, m.Content, m.ToolCalls, m.ToolCallID})
	}
	parts := make([]map[string]any, 0, len(m.Images)+1)
	if m.Content != "" {
		parts = append(parts, map[string]any{"type": "text", "text": m.Content})
	}
	for _, img := range m.Images {
		parts = append(parts, map[string]any{
			"type":      "image_url",
			"image_url": map[string]string{"url": img},
		})
	}
	out := map[string]any{"role": m.Role, "content": parts}
	if len(m.ToolCalls) > 0 {
		out["tool_calls"] = m.ToolCalls
	}
	return json.Marshal(out)
}

// StreamOptions OpenAI 兼容流式选项。
type StreamOptions struct {
	// IncludeUsage 为 true 时服务在最后一个 chunk 返回 usage
	// （不支持该字段的服务会静默忽略，此时降级为估算）。
	IncludeUsage bool `json:"include_usage"`
}

// ChatRequest OpenAI 兼容的对话请求。
type ChatRequest struct {
	Model         string         `json:"model"`
	Messages      []Message      `json:"messages"`
	Temperature   float64        `json:"temperature"`
	Stream        bool           `json:"stream"`
	StreamOptions *StreamOptions `json:"stream_options,omitempty"`
	Tools         []ToolDef      `json:"tools,omitempty"`
	ToolChoice    string         `json:"tool_choice,omitempty"`
}
