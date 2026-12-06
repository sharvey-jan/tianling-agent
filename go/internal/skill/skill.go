// Package skill 技能/插件体系（类 MCP 协议的端侧实现）。
// 技能由 JSON Schema 声明工具能力，M1 内置基础技能；后续支持
// 工作流录制固化与外部技能包导入。
package skill

import "time"

// Tool 技能暴露的工具。
type Tool struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	// Parameters JSON Schema 形式的参数声明。
	Parameters string `json:"parameters"`
}

// Skill 一项技能包。
type Skill struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Description string `json:"description"`
	Builtin     bool   `json:"builtin"`
	Tools       []Tool `json:"tools"`
	CreatedAt   string `json:"createdAt"`
}

// Registry 技能注册表。
type Registry struct {
	skills map[string]*Skill
	order  []string
}

// NewRegistry 创建注册表并装载内置技能。
func NewRegistry() *Registry {
	r := &Registry{skills: map[string]*Skill{}}
	now := time.Now().Format(time.RFC3339)
	r.Register(&Skill{
		ID: "builtin.chat", Name: "智能对话", Version: "1.0.0",
		Description: "端云混合推理的流式对话能力",
		Builtin:     true, CreatedAt: now,
		Tools: []Tool{{
			Name:        "chat",
			Description: "流式对话补全",
			Parameters:  `{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}`,
		}},
	})
	r.Register(&Skill{
		ID: "builtin.kb", Name: "本地知识库", Version: "1.0.0",
		Description: "浏览器内文档解析与混合检索（BM25+向量）",
		Builtin:     true, CreatedAt: now,
		Tools: []Tool{
			{
				Name:        "kb_search",
				Description: "在本地知识库中检索相关片段",
				Parameters:  `{"type":"object","properties":{"query":{"type":"string"},"topK":{"type":"integer"}},"required":["query"]}`,
			},
			{
				Name:        "kb_ingest",
				Description: "解析并索引本地文档",
				Parameters:  `{"type":"object","properties":{"name":{"type":"string"},"content":{"type":"string"}},"required":["name","content"]}`,
			},
		},
	})
	return r
}

// Register 注册技能。
func (r *Registry) Register(s *Skill) {
	if _, ok := r.skills[s.ID]; !ok {
		r.order = append(r.order, s.ID)
	}
	r.skills[s.ID] = s
}

// List 全部技能。
func (r *Registry) List() []*Skill {
	out := make([]*Skill, 0, len(r.order))
	for _, id := range r.order {
		out = append(out, r.skills[id])
	}
	return out
}
