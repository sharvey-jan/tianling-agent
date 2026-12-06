package llm

import "testing"

func newTestRouter(mode string, localOK, cloudOK bool) *Router {
	cfg := Config{RouteMode: mode}
	if localOK {
		cfg.LocalBaseURL = "/api/ollama"
		cfg.LocalModel = "qwen2.5:7b"
	}
	if cloudOK {
		cfg.CloudAPIKey = "sk-test"
		cfg.CloudModel = "deepseek-chat"
	}
	return NewRouter(NewClient(cfg))
}

func TestDecidePrivacyForcesLocal(t *testing.T) {
	r := newTestRouter("auto", true, true)
	d := r.Decide("这份薪资表怎么解读", true, true)
	if d.Provider != ProviderLocal {
		t.Fatalf("隐私内容应走本地，got %s", d.Provider)
	}
}

func TestDecidePrivacyFallsBackCloudWhenNoLocal(t *testing.T) {
	r := newTestRouter("auto", false, true)
	d := r.Decide("合同里有银行卡密码", true, true)
	if d.Provider != ProviderCloud {
		t.Fatalf("本地不可用时应降级云端，got %s", d.Provider)
	}
}

func TestDecideComplexGoesCloud(t *testing.T) {
	r := newTestRouter("auto", true, true)
	d := r.Decide("请分析这份报告的架构并总结核心结论", true, true)
	if d.Provider != ProviderCloud {
		t.Fatalf("复杂任务应走云端，got %s（%s）", d.Provider, d.Reason)
	}
}

func TestDecideSimpleGoesLocal(t *testing.T) {
	r := newTestRouter("auto", true, true)
	d := r.Decide("你好", true, true)
	if d.Provider != ProviderLocal {
		t.Fatalf("简单任务应走本地，got %s", d.Provider)
	}
}

func TestDecideModeOverrides(t *testing.T) {
	r := newTestRouter("cloud", true, true)
	if d := r.Decide("你好", true, true); d.Provider != ProviderCloud {
		t.Fatalf("cloud 模式应强制云端，got %s", d.Provider)
	}
	r = newTestRouter("local", true, true)
	if d := r.Decide("分析报告", true, true); d.Provider != ProviderLocal {
		t.Fatalf("local 模式应强制本地，got %s", d.Provider)
	}
}

func TestDecideUnavailableFallback(t *testing.T) {
	// local 模式但本地不可用 → 云端
	r := newTestRouter("local", false, true)
	d := r.Decide("你好", true, true)
	if d.Provider != ProviderCloud {
		t.Fatalf("local 不可用应降级云端，got %s", d.Provider)
	}
	// 全部不可用 → 空决策 + 原因
	r = newTestRouter("auto", false, false)
	d = r.Decide("你好", false, false)
	if d.Provider != "" || d.Reason == "" {
		t.Fatalf("全部不可用应返回空决策与原因，got %+v", d)
	}
}
