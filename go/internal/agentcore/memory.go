// 长期记忆注入：把前端传入的跨会话用户事实与偏好拼成提示词段落，注入 Worker 系统提示词。
// 关键约束：单条记忆压平为一行并截断至 maxMemoryItem，整段总长不超过 maxMemoryTotal，
// 超出预算时停止追加后续条目，避免 token 失控。
package agentcore

import (
	"strings"
)

// 用户长期记忆注入：前端从记忆库取出内容列表，随 chat/orchestrate payload 传入，
// 注入到系统提示词，让智能体跨会话记住用户偏好与关键事实。

// maxMemoryTotal 单次注入的记忆总长度上限（字符），防止 token 失控。
const maxMemoryTotal = 2000

// maxMemoryItem 单条记忆注入长度上限（字符）。
const maxMemoryItem = 200

// memoryBlock 把用户长期记忆拼成提示词段落；无有效记忆时返回空串。
// 每条记忆占一行（内容压平为一行），总长超出 maxMemoryTotal 时停止注入后续条目。
func memoryBlock(memories []string) string {
	var sb strings.Builder
	total := 0
	for _, m := range memories {
		m = oneLine(m)
		if m == "" {
			continue
		}
		line := clip(m, maxMemoryItem)
		n := len([]rune(line))
		if total+n > maxMemoryTotal {
			break
		}
		if total == 0 {
			sb.WriteString("\n\n【用户长期记忆】以下是此前会话中沉淀的用户事实与偏好，回答时自然运用；与当前问题无关时忽略，不要复述本段。")
		}
		total += n
		sb.WriteString("\n- ")
		sb.WriteString(line)
	}
	return sb.String()
}

// oneLine 压平空白（换行/连续空格合并为单个空格），保证每条记忆只占一行；空串返回空串。
func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}
