// 技能包注入：把用户启用的技能包名称、用途与要求拼成提示词段落，注入 Worker 系统提示词。
// 关键约束：名称与 prompt 任一为空的包视为无效并跳过；单个包 prompt 截断至
// maxPackPrompt，避免提示词失控。
package agentcore

import (
	"fmt"
	"strings"
)

// SkillPack 技能市场里启用的技能包：由前端随 chat/orchestrate payload 传入，
// 注入到系统提示词与规划提示中，使智能体按技能包要求组织输出。
type SkillPack struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Prompt      string `json:"prompt"`
}

// maxPackPrompt 单个技能包 prompt 注入长度上限（字符），防止提示词失控。
const maxPackPrompt = 1200

// skillPackBlock 把启用的技能包拼成提示词段落；无有效包时返回空串。
// 名称与 prompt 任一为空即视为无效包，直接跳过。
func skillPackBlock(packs []SkillPack) string {
	var sb strings.Builder
	n := 0
	for _, p := range packs {
		name := strings.TrimSpace(p.Name)
		prompt := strings.TrimSpace(p.Prompt)
		if name == "" || prompt == "" {
			continue
		}
		if n == 0 {
			sb.WriteString("\n\n【可用技能包】以下是用户在技能市场启用的技能。当任务与其用途匹配时，必须遵循对应技能包的要求组织输出；不匹配时忽略。")
		}
		fmt.Fprintf(&sb, "\n\n### 技能包：%s\n用途：%s\n要求：%s", name, strings.TrimSpace(p.Description), clip(prompt, maxPackPrompt))
		n++
	}
	return sb.String()
}

// countPacks 统计有效技能包数量（名称与 prompt 均非空）。
func countPacks(packs []SkillPack) int {
	n := 0
	for _, p := range packs {
		if strings.TrimSpace(p.Name) != "" && strings.TrimSpace(p.Prompt) != "" {
			n++
		}
	}
	return n
}

// packNames 列出有效技能包名称，用于活动流展示。
func packNames(packs []SkillPack) string {
	names := make([]string, 0, len(packs))
	for _, p := range packs {
		if name := strings.TrimSpace(p.Name); name != "" && strings.TrimSpace(p.Prompt) != "" {
			names = append(names, name)
		}
	}
	return strings.Join(names, "、")
}
