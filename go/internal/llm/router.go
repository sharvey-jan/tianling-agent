package llm

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// Decision 路由决策结果。
type Decision struct {
	Provider Provider `json:"provider"`
	Model    string   `json:"model"`
	Reason   string   `json:"reason"`
}

// 复杂任务信号：需要深度推理，倾向云端。
var complexSignals = []string{
	"总结", "总结一下", "分析", "归纳", "对比", "评估", "报告", "方案", "策划",
	"代码", "重构", "调试", "算法", "设计", "架构", "论文", "润色", "提炼",
	"梳理", "规划", "决策", "为什么", "如何系统", "深度", "全面",
}

// 隐私信号：涉及敏感内容，强制走本地。
var privacySignals = []string{
	"机密", "内部资料", "薪资", "工资", "合同", "身份证", "银行卡", "密码",
	"客户名单", "财务数据", "财报未公开", "人事", "绩效", "股权", "保密",
}

// 简单任务信号：轻量请求，本地即可。
var simpleSignals = []string{
	"你好", "您好", "hello", "hi", "谢谢", "感谢", "再见", "在吗",
	"翻译", "改写", "扩写", "续写", "格式化", "列表",
}

// Router 端云混合推理路由器。
type Router struct {
	client *Client
}

// NewRouter 创建路由器。
func NewRouter(client *Client) *Router {
	return &Router{client: client}
}

// Decide 根据任务属性选择推理提供方。
// 规则：显式模式优先；auto 模式下按 隐私 > 复杂度 > 简单度 打分，
// 并结合可用性降级（云端无 Key 或本地不可达时自动切换）。
func (r *Router) Decide(prompt string, localAvailable, cloudAvailable bool) Decision {
	cfg := r.client.Config()
	mode := RouteMode(cfg.RouteMode)

	localOK := localAvailable && cfg.LocalBaseURL != "" && cfg.LocalModel != ""
	cloudOK := cloudAvailable && cfg.CloudAPIKey != "" && cfg.CloudModel != ""

	switch mode {
	case RouteLocal:
		if localOK {
			return Decision{ProviderLocal, cfg.LocalModel, "指定本地模式"}
		}
		if cloudOK {
			return Decision{ProviderCloud, cfg.CloudModel, "本地不可用，降级云端"}
		}
	case RouteCloud:
		if cloudOK {
			return Decision{ProviderCloud, cfg.CloudModel, "指定云端模式"}
		}
		if localOK {
			return Decision{ProviderLocal, cfg.LocalModel, "云端不可用，降级本地"}
		}
	default: // auto
		score := r.score(prompt)
		switch {
		case score.privacy > 0:
			if localOK {
				return Decision{ProviderLocal, cfg.LocalModel, "检测到隐私内容，本地处理"}
			}
			if cloudOK {
				return Decision{ProviderCloud, cfg.CloudModel, "隐私内容但本地不可用（建议配置本地模型）"}
			}
		case score.complex >= 2:
			if cloudOK {
				return Decision{ProviderCloud, cfg.CloudModel, fmt.Sprintf("复杂任务(信号%d项)，云端深度推理", score.complex)}
			}
			if localOK {
				return Decision{ProviderLocal, cfg.LocalModel, "复杂任务但云端不可用"}
			}
		case score.complex == 1:
			if localOK {
				return Decision{ProviderLocal, cfg.LocalModel, "轻量任务，本地处理"}
			}
			if cloudOK {
				return Decision{ProviderCloud, cfg.CloudModel, "本地不可用"}
			}
		default:
			if localOK {
				return Decision{ProviderLocal, cfg.LocalModel, "简单任务，本地快速响应"}
			}
			if cloudOK {
				return Decision{ProviderCloud, cfg.CloudModel, "本地不可用"}
			}
		}
	}
	return Decision{"", "", "没有可用的推理提供方，请检查配置"}
}

type routeScore struct {
	privacy  int
	complex  int
	simple   int
	lengthOK bool
}

func (r *Router) score(prompt string) routeScore {
	s := routeScore{}
	lower := strings.ToLower(prompt)
	for _, k := range privacySignals {
		if strings.Contains(prompt, k) || strings.Contains(lower, k) {
			s.privacy++
		}
	}
	for _, k := range complexSignals {
		if strings.Contains(prompt, k) || strings.Contains(lower, k) {
			s.complex++
		}
	}
	for _, k := range simpleSignals {
		if strings.Contains(lower, k) {
			s.simple++
		}
	}
	if utf8.RuneCountInString(prompt) > 600 {
		s.lengthOK = true
		s.complex++
	}
	// 附加简单性：非常短的输入
	if utf8.RuneCountInString(prompt) < 30 && s.complex == 0 {
		s.simple++
	}
	return s
}
