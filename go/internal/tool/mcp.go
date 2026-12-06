package tool

import (
	"encoding/json"
	"fmt"
	"strings"

	"tianling/agent/internal/jshttp"
)

// MCP（Model Context Protocol）客户端：通过 Streamable HTTP 传输
// 连接外部 MCP 服务，把其工具包装成本地可调用工具。

type mcpServerConfig struct {
	Name    string            `json:"name"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

type mcpClient struct {
	cfg     mcpServerConfig
	session string
	nextID  int
}

func (c *mcpClient) rpc(method string, params any, notify bool) (json.RawMessage, error) {
	payload := map[string]any{"jsonrpc": "2.0", "method": method}
	if params != nil {
		payload["params"] = params
	}
	var reqID int
	if !notify {
		c.nextID++
		reqID = c.nextID
		payload["id"] = reqID
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	headers := map[string]string{
		"Content-Type": "application/json",
		"Accept":       "application/json, text/event-stream",
	}
	for k, v := range c.cfg.Headers {
		headers[k] = v
	}
	if c.session != "" {
		headers["Mcp-Session-Id"] = c.session
	}
	resp, err := jshttp.Request("POST", c.cfg.URL, headers, body)
	if err != nil {
		return nil, err
	}
	if v := resp.Headers["mcp-session-id"]; v != "" {
		c.session = v
	}
	if resp.Status >= 400 {
		return nil, fmt.Errorf("HTTP %d: %s", resp.Status, clipText(resp.Body, 200))
	}
	if notify {
		return nil, nil
	}
	data := extractRPCJSON(resp.Body)
	if data == "" {
		return nil, fmt.Errorf("响应为空")
	}
	var env struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal([]byte(data), &env); err != nil {
		return nil, fmt.Errorf("响应解析失败: %w", err)
	}
	if env.Error != nil {
		return nil, fmt.Errorf("MCP 错误 %d: %s", env.Error.Code, env.Error.Message)
	}
	return env.Result, nil
}

// extractRPCJSON 兼容 JSON 与 SSE（event: message / data: {...}）两种响应。
func extractRPCJSON(body string) string {
	body = strings.TrimSpace(body)
	if strings.HasPrefix(body, "{") {
		return body
	}
	lines := strings.Split(body, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if strings.HasPrefix(line, "data:") {
			data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if strings.HasPrefix(data, "{") {
				return data
			}
		}
	}
	return ""
}

func (c *mcpClient) initialize() error {
	_, err := c.rpc("initialize", map[string]any{
		"protocolVersion": "2024-11-05",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]string{"name": "tianling", "version": "0.1.0"},
	}, false)
	if err != nil {
		return err
	}
	// 通知失败不影响后续调用
	_, _ = c.rpc("notifications/initialized", nil, true)
	return nil
}

type mcpToolDef struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
}

func (c *mcpClient) listTools() ([]mcpToolDef, error) {
	raw, err := c.rpc("tools/list", map[string]any{}, false)
	if err != nil {
		return nil, err
	}
	var res struct {
		Tools []mcpToolDef `json:"tools"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, err
	}
	return res.Tools, nil
}

func (c *mcpClient) callTool(name string, args map[string]any) (string, error) {
	raw, err := c.rpc("tools/call", map[string]any{"name": name, "arguments": args}, false)
	if err != nil {
		return "", err
	}
	var res struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		IsError bool `json:"isError"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", err
	}
	var sb strings.Builder
	for _, c := range res.Content {
		if c.Text != "" {
			if sb.Len() > 0 {
				sb.WriteString("\n")
			}
			sb.WriteString(c.Text)
		}
	}
	out := strings.TrimSpace(sb.String())
	if res.IsError {
		return "", fmt.Errorf("%s", clipText(out, 300))
	}
	if out == "" {
		out = "（工具未返回文本内容）"
	}
	return out, nil
}

type mcpTool struct {
	client  *mcpClient
	server  string
	def     mcpToolDef
	exposed string
}

func (t *mcpTool) Name() string { return t.exposed }
func (t *mcpTool) Description() string {
	desc := t.def.Description
	if desc == "" {
		desc = "MCP 工具 " + t.def.Name
	}
	return fmt.Sprintf("[MCP · %s] %s", t.server, desc)
}
func (t *mcpTool) Schema() string {
	if len(t.def.InputSchema) > 0 {
		return string(t.def.InputSchema)
	}
	return `{"type":"object","properties":{}}`
}
func (t *mcpTool) Kind() Kind      { return KindMCP }
func (t *mcpTool) Display() string { return fmt.Sprintf("%s · %s", t.server, t.def.Name) }

func (t *mcpTool) Run(args map[string]any) (string, error) {
	return t.client.callTool(t.def.Name, args)
}

// LoadMCP 依据 JSON 配置连接 MCP 服务并注册其工具。
// 返回新增工具数量与每个服务的错误信息。
func (r *Registry) LoadMCP(configJSON string) (int, []string) {
	r.removeKind(KindMCP)
	if strings.TrimSpace(configJSON) == "" {
		return 0, nil
	}
	var servers []mcpServerConfig
	if err := json.Unmarshal([]byte(configJSON), &servers); err != nil {
		return 0, []string{"MCP 配置解析失败: " + err.Error()}
	}
	added := 0
	var errs []string
	for _, cfg := range servers {
		if strings.TrimSpace(cfg.URL) == "" {
			continue
		}
		name := strings.TrimSpace(cfg.Name)
		if name == "" {
			name = cfg.URL
		}
		c := &mcpClient{cfg: cfg}
		if err := c.initialize(); err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", name, err))
			continue
		}
		defs, err := c.listTools()
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", name, err))
			continue
		}
		for _, d := range defs {
			r.Add(&mcpTool{
				client:  c,
				server:  name,
				def:     d,
				exposed: sanitizeToolName("mcp_" + name + "_" + d.Name),
			})
			added++
		}
	}
	return added, errs
}

func sanitizeToolName(s string) string {
	var sb strings.Builder
	for _, c := range s {
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-' {
			sb.WriteRune(c)
		} else {
			sb.WriteByte('_')
		}
	}
	out := sb.String()
	if len(out) > 60 {
		out = out[:60]
	}
	return out
}
