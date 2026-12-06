package tool

import (
	"fmt"
	"strings"

	"tianling/agent/internal/llm"
)

// 技能：由固定 Prompt 驱动的能力，模型可通过函数调用触发，
// UI 中以 skill 类型活动展示。

type llmSkill struct {
	client  *llm.Client
	router  *llm.Router
	name    string
	display string
	desc    string
	schema  string
	system  string
}

func (s *llmSkill) Name() string        { return s.name }
func (s *llmSkill) Description() string { return s.desc }
func (s *llmSkill) Schema() string      { return s.schema }
func (s *llmSkill) Kind() Kind          { return KindSkill }
func (s *llmSkill) Display() string     { return s.display }

func (s *llmSkill) Run(args map[string]any) (string, error) {
	if s.client == nil || s.router == nil {
		return "", fmt.Errorf("技能运行环境未就绪")
	}
	user := buildSkillInput(args)
	if strings.TrimSpace(user) == "" {
		return "", fmt.Errorf("缺少输入内容")
	}
	req := llm.ChatRequest{
		Messages: []llm.Message{
			{Role: "system", Content: s.system},
			{Role: "user", Content: user},
		},
		Temperature: 0.3,
	}
	out, _, err := s.client.Run(s.router, user, req, nil)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(out), nil
}

func buildSkillInput(args map[string]any) string {
	var sb strings.Builder
	if text := argString(args, "text"); text != "" {
		sb.WriteString(text)
	}
	if topic := argString(args, "topic"); topic != "" {
		sb.WriteString(topic)
	}
	if target := argString(args, "target"); target != "" {
		sb.WriteString("\n\n目标语言：" + target)
	}
	if fields := argString(args, "fields"); fields != "" {
		sb.WriteString("\n\n需要抽取的字段：" + fields)
	}
	if n := argInt(args, "maxWords", 0); n > 0 {
		sb.WriteString(fmt.Sprintf("\n\n篇幅不超过 %d 字。", n))
	}
	return sb.String()
}

func (r *Registry) registerSkills() {
	if r.opts.Client == nil || r.opts.Router == nil {
		return
	}
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_summarize", display: "摘要提炼",
		desc:   "对给定文本做结构化摘要，提炼关键结论与数据，适合长文压缩",
		schema: `{"type":"object","properties":{"text":{"type":"string","description":"待摘要的文本"},"maxWords":{"type":"integer","description":"摘要字数上限"}},"required":["text"]}`,
		system: "你是文档摘要技能。输出简洁、结构化的摘要，保留关键事实、数字与结论，不要寒暄或复述指令。",
	})
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_translate", display: "翻译润色",
		desc:   "把文本翻译为目标语言，术语准确、语气自然",
		schema: `{"type":"object","properties":{"text":{"type":"string","description":"待翻译文本"},"target":{"type":"string","description":"目标语言，如 英文/日文，默认中文"}},"required":["text"]}`,
		system: "你是翻译技能。只输出译文，保持术语准确、表达自然，不要解释翻译过程。",
	})
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_outline", display: "结构大纲",
		desc:   "为主题生成层次清晰的 Markdown 大纲，适合写报告/方案前规划",
		schema: `{"type":"object","properties":{"topic":{"type":"string","description":"主题或任务描述"}},"required":["topic"]}`,
		system: "你是结构规划技能。输出 Markdown 三级大纲（# / ## / ###），层级清晰、覆盖主题关键要点，不要输出多余说明。",
	})
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_extract", display: "信息抽取",
		desc:   "从文本中抽取指定字段，输出 JSON，适合把资料转成结构化数据",
		schema: `{"type":"object","properties":{"text":{"type":"string","description":"原始文本"},"fields":{"type":"string","description":"需要抽取的字段，逗号分隔"}},"required":["text","fields"]}`,
		system: "你是信息抽取技能。从给定文本中抽取指定字段，只输出 JSON 对象，缺失字段用空字符串，不要输出解释。",
	})
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_copywriting", display: "文案创作",
		desc:   "根据主题与渠道创作标题、正文、短文案，适合公众号、海报、社媒",
		schema: `{"type":"object","properties":{"topic":{"type":"string","description":"主题或产品"},"tone":{"type":"string","description":"语气，如专业/活泼/温情"},"channel":{"type":"string","description":"渠道，如公众号/朋友圈/海报"}},"required":["topic"]}`,
		system: "你是资深文案创作技能。输出可直接使用的中文文案：先给 3 个标题，再给一段正文或短文案，贴合渠道与语气，不要解释创作过程。",
	})
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_finance", display: "理财顾问",
		desc:   "提供预算、储蓄、资产配置等一般性理财知识与思路，不构成投资建议",
		schema: `{"type":"object","properties":{"question":{"type":"string","description":"理财问题"},"context":{"type":"string","description":"收入、目标、风险偏好等背景"}},"required":["question"]}`,
		system: "你是理财知识顾问。给出结构化、可执行的一般性建议（预算、储蓄、资产配置原则、风险提示），不推荐具体股票或基金代码，不要承诺收益，并在结尾注明不构成投资建议。",
	})
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_minutes", display: "会议纪要",
		desc:   "把会议记录整理成议题、结论、待办与责任人，输出结构化纪要",
		schema: `{"type":"object","properties":{"text":{"type":"string","description":"会议原始记录"},"goal":{"type":"string","description":"会议目标，可选"}},"required":["text"]}`,
		system: "你是会议纪要技能。输出 Markdown 纪要，包含：会议主题、关键讨论、明确结论、待办事项（负责人 + 截止时间，缺失则标注待确认）。不要编造未出现的信息。",
	})
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_email", display: "邮件撰写",
		desc:   "按意图生成商务邮件，包含主题、称呼、正文与落款",
		schema: `{"type":"object","properties":{"intent":{"type":"string","description":"想表达的事情"},"tone":{"type":"string","description":"语气，如正式/友好/坚定"}},"required":["intent"]}`,
		system: "你是商务邮件写作技能。输出完整邮件：主题、称呼、正文（分段、简洁）、落款。语言得体，避免空话。",
	})
	r.Add(&llmSkill{
		client: r.opts.Client, router: r.opts.Router,
		name: "skill_proposal", display: "方案策划",
		desc:   "围绕目标产出结构化方案：背景、目标、策略、执行计划、风险与指标",
		schema: `{"type":"object","properties":{"topic":{"type":"string","description":"方案主题"},"constraints":{"type":"string","description":"资源、预算、时间等约束"}},"required":["topic"]}`,
		system: "你是方案策划技能。输出结构化 Markdown 方案：背景与问题、目标（可衡量）、策略、分阶段执行计划、风险与应对、衡量指标。结合给定约束，不要空泛。",
	})
}
