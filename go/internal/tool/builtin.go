package tool

import (
	"encoding/json"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"tianling/agent/internal/jshttp"
	"tianling/agent/internal/llm"
	"tianling/agent/internal/rag"
)

// ---- 内置工具注册 ----

func (r *Registry) registerBuiltins() {
	r.Add(&timeTool{})
	r.Add(&calcTool{})
	r.Add(&webSearchTool{client: r.opts.Client})
	if r.opts.Index != nil {
		r.Add(&kbSearchTool{ix: r.opts.Index, embed: r.opts.Embed})
	}
}

// ---- 当前时间 ----

type timeTool struct{}

func (*timeTool) Name() string { return "get_time" }
func (*timeTool) Description() string {
	return "获取当前本地日期、时间与星期，用于需要实时时间的问题"
}
func (*timeTool) Schema() string  { return `{"type":"object","properties":{}}` }
func (*timeTool) Kind() Kind      { return KindTool }
func (*timeTool) Display() string { return "获取当前时间" }

func (*timeTool) Run(args map[string]any) (string, error) {
	now := time.Now()
	weekday := [...]string{"周日", "周一", "周二", "周三", "周四", "周五", "周六"}[now.Weekday()]
	return fmt.Sprintf("当前时间：%s %s（%s）", now.Format("2006-01-02 15:04:05"), weekday, now.Format("MST")), nil
}

// ---- 计算器 ----

type calcTool struct{}

func (*calcTool) Name() string { return "calc" }
func (*calcTool) Description() string {
	return "计算数学表达式，支持 + - * / % 与括号，用于精确算术"
}
func (*calcTool) Schema() string {
	return `{"type":"object","properties":{"expression":{"type":"string","description":"数学表达式，如 (12.5*4-3)/2"}},"required":["expression"]}`
}
func (*calcTool) Kind() Kind      { return KindTool }
func (*calcTool) Display() string { return "计算表达式" }

func (*calcTool) Run(args map[string]any) (string, error) {
	expr := strings.TrimSpace(argString(args, "expression"))
	if expr == "" {
		return "", fmt.Errorf("缺少 expression 参数")
	}
	v, err := evalExpr(expr)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s = %s", expr, strconv.FormatFloat(v, 'f', -1, 64)), nil
}

type exprParser struct {
	s []rune
	i int
}

func evalExpr(src string) (float64, error) {
	p := &exprParser{s: []rune(src)}
	v, err := p.parseExpr()
	if err != nil {
		return 0, err
	}
	p.skip()
	if p.i < len(p.s) {
		return 0, fmt.Errorf("无法解析字符 %q", string(p.s[p.i]))
	}
	return v, nil
}

func (p *exprParser) skip() {
	for p.i < len(p.s) && (p.s[p.i] == ' ' || p.s[p.i] == '\t') {
		p.i++
	}
}

func (p *exprParser) parseExpr() (float64, error) {
	v, err := p.parseTerm()
	if err != nil {
		return 0, err
	}
	for {
		p.skip()
		if p.i >= len(p.s) {
			return v, nil
		}
		op := p.s[p.i]
		if op != '+' && op != '-' {
			return v, nil
		}
		p.i++
		rhs, err := p.parseTerm()
		if err != nil {
			return 0, err
		}
		if op == '+' {
			v += rhs
		} else {
			v -= rhs
		}
	}
}

func (p *exprParser) parseTerm() (float64, error) {
	v, err := p.parseFactor()
	if err != nil {
		return 0, err
	}
	for {
		p.skip()
		if p.i >= len(p.s) {
			return v, nil
		}
		op := p.s[p.i]
		if op != '*' && op != '/' && op != '%' {
			return v, nil
		}
		p.i++
		rhs, err := p.parseFactor()
		if err != nil {
			return 0, err
		}
		switch op {
		case '*':
			v *= rhs
		case '/':
			if rhs == 0 {
				return 0, fmt.Errorf("除数不能为 0")
			}
			v /= rhs
		case '%':
			if rhs == 0 {
				return 0, fmt.Errorf("取模的除数不能为 0")
			}
			v = float64(int64(v) % int64(rhs))
		}
	}
}

func (p *exprParser) parseFactor() (float64, error) {
	p.skip()
	if p.i >= len(p.s) {
		return 0, fmt.Errorf("表达式不完整")
	}
	switch c := p.s[p.i]; {
	case c == '-':
		p.i++
		v, err := p.parseFactor()
		return -v, err
	case c == '+':
		p.i++
		return p.parseFactor()
	case c == '(':
		p.i++
		v, err := p.parseExpr()
		if err != nil {
			return 0, err
		}
		p.skip()
		if p.i >= len(p.s) || p.s[p.i] != ')' {
			return 0, fmt.Errorf("缺少右括号")
		}
		p.i++
		return v, nil
	case c >= '0' && c <= '9' || c == '.':
		start := p.i
		for p.i < len(p.s) && (p.s[p.i] >= '0' && p.s[p.i] <= '9' || p.s[p.i] == '.') {
			p.i++
		}
		return strconv.ParseFloat(string(p.s[start:p.i]), 64)
	default:
		return 0, fmt.Errorf("无法解析字符 %q", string(c))
	}
}

// ---- 知识库检索 ----

type kbSearchTool struct {
	ix    *rag.Index
	embed func() rag.Embedder
}

func (*kbSearchTool) Name() string { return "kb_search" }
func (*kbSearchTool) Description() string {
	return "在本地知识库中检索与问题相关的文档片段，回答内部资料问题时优先使用"
}
func (*kbSearchTool) Schema() string {
	return `{"type":"object","properties":{"query":{"type":"string"},"topK":{"type":"integer","description":"返回条数，默认 4"}},"required":["query"]}`
}
func (*kbSearchTool) Kind() Kind      { return KindKB }
func (*kbSearchTool) Display() string { return "检索知识库" }

func (t *kbSearchTool) Run(args map[string]any) (string, error) {
	query := strings.TrimSpace(argString(args, "query"))
	if query == "" {
		return "", fmt.Errorf("缺少 query 参数")
	}
	if t.ix == nil {
		return "本地知识库未初始化", nil
	}
	topK := argInt(args, "topK", 4)
	if topK < 1 || topK > 10 {
		topK = 4
	}
	var emb rag.Embedder
	if t.embed != nil {
		emb = t.embed()
	}
	hits := t.ix.Search(query, topK, emb)
	if len(hits) == 0 {
		return "本地知识库未检索到相关内容", nil
	}
	var sb strings.Builder
	for i, h := range hits {
		fmt.Fprintf(&sb, "%d. [%s] %s\n", i+1, h.Doc, clipText(strings.Join(strings.Fields(h.Chunk.Text), " "), 320))
	}
	return sb.String(), nil
}

// ---- 网络搜索 ----

type webSearchTool struct {
	client *llm.Client
}

func (*webSearchTool) Name() string { return "web_search" }
func (*webSearchTool) Description() string {
	return "联网搜索公开信息，返回标题、链接与摘要；查询实时新闻、资料、事实时使用"
}
func (*webSearchTool) Schema() string {
	return `{"type":"object","properties":{"query":{"type":"string","description":"搜索关键词"},"limit":{"type":"integer","description":"结果条数，默认 5"}},"required":["query"]}`
}
func (*webSearchTool) Kind() Kind      { return KindWeb }
func (*webSearchTool) Display() string { return "网络搜索" }

func (t *webSearchTool) Run(args map[string]any) (string, error) {
	query := strings.TrimSpace(argString(args, "query"))
	if query == "" {
		return "", fmt.Errorf("缺少 query 参数")
	}
	limit := argInt(args, "limit", 5)
	if limit < 1 || limit > 10 {
		limit = 5
	}

	cfg := llm.Config{}
	if t.client != nil {
		cfg = t.client.Config()
	}
	if cfg.SearchProvider == "" || cfg.SearchProvider == "deepseek" {
		base := cfg.CloudBaseURL
		key := cfg.SearchAPIKey
		if cfg.CloudProvider == "deepseek" {
			if key == "" {
				key = cfg.CloudAPIKey
			}
		} else {
			base = "/api/deepseek"
		}
		if strings.TrimSpace(key) == "" {
			out, err := bingSearch(query, limit, cfg.SearchBaseURL)
			if err != nil {
				return "", err
			}
			return "（未配置 DeepSeek 搜索 Key，已回退 Bing 网页搜索）\n" + out, nil
		}
		return deepseekSearch(base, key, query, limit)
	}
	return bingSearch(query, limit, cfg.SearchBaseURL)
}

// deepseekSearch 调用 DeepSeek 官方联网搜索接口 /v1/tools/search。
func deepseekSearch(base, key, query string, limit int) (string, error) {
	if r := []rune(query); len(r) > 128 {
		query = string(r[:128])
	}
	u := strings.TrimSuffix(base, "/") + "/v1/tools/search"
	body, _ := json.Marshal(map[string]any{
		"query":        query,
		"count":        limit,
		"need_content": false,
	})
	raw, err := jshttp.PostJSON(u, map[string]string{
		"Authorization": "Bearer " + key,
		"Content-Type":  "application/json",
	}, body)
	if err != nil {
		return "", fmt.Errorf("DeepSeek 搜索失败: %w", err)
	}
	var res struct {
		Results []struct {
			Title       string  `json:"title"`
			URL         string  `json:"url"`
			Snippet     string  `json:"snippet"`
			Summary     string  `json:"summary"`
			SiteName    *string `json:"site_name"`
			RerankScore float64 `json:"rerank_score"`
			Date        *string `json:"date"`
		} `json:"results"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", fmt.Errorf("搜索结果解析失败: %w", err)
	}
	if len(res.Results) == 0 {
		return "DeepSeek 搜索未返回结果", nil
	}
	var sb strings.Builder
	sb.WriteString("DeepSeek 联网搜索结果：\n")
	for i, r := range res.Results {
		text := r.Summary
		if strings.TrimSpace(text) == "" {
			text = r.Snippet
		}
		fmt.Fprintf(&sb, "%d. %s\n   %s\n   %s\n", i+1, r.Title, r.URL, clipText(strings.Join(strings.Fields(text), " "), 500))
		meta := ""
		if r.SiteName != nil && *r.SiteName != "" {
			meta = *r.SiteName
		}
		if r.Date != nil && *r.Date != "" {
			if meta != "" {
				meta += " · "
			}
			meta += *r.Date
		}
		if meta != "" {
			fmt.Fprintf(&sb, "   来源: %s\n", meta)
		}
	}
	return sb.String(), nil
}

// bingSearch 抓取 Bing 网页搜索结果（无 DeepSeek Key 时的回退）。
func bingSearch(query string, limit int, searchBaseURL string) (string, error) {
	base := strings.TrimSuffix(searchBaseURL, "/")
	if base == "" {
		base = "/api/search"
	}
	u := base + "/search?q=" + url.QueryEscape(query) + "&count=" + strconv.Itoa(limit) + "&setlang=zh-CN"
	body, err := jshttp.GetText(u, map[string]string{
		"User-Agent":      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
		"Accept-Language": "zh-CN,zh;q=0.9",
		"Accept":          "text/html,application/xhtml+xml",
	})
	if err != nil {
		return "", fmt.Errorf("搜索请求失败: %w", err)
	}
	results := parseSearchHTML(body, limit)
	if len(results) == 0 {
		return "未搜索到结果（可能是网络不可用或搜索代理未启用）", nil
	}
	var sb strings.Builder
	sb.WriteString("搜索结果：\n")
	for i, r := range results {
		fmt.Fprintf(&sb, "%d. %s\n   %s\n   %s\n", i+1, r.Title, r.URL, r.Snippet)
	}
	return sb.String(), nil
}

type searchResult struct {
	Title   string
	URL     string
	Snippet string
}

var (
	reDropBlocks = regexp.MustCompile(`(?is)<script[\s\S]*?</script>|<style[\s\S]*?</style>`)
	reAlgoSplit  = regexp.MustCompile(`<li class="b_algo"`)
	reResultLink = regexp.MustCompile(`(?s)<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>`)
	reSnippet    = regexp.MustCompile(`(?s)<p[^>]*>([\s\S]*?)</p>`)
	reTags       = regexp.MustCompile(`<[^>]+>`)
)

func parseSearchHTML(doc string, limit int) []searchResult {
	doc = reDropBlocks.ReplaceAllString(doc, " ")
	blocks := reAlgoSplit.Split(doc, -1)
	if len(blocks) <= 1 {
		return nil
	}
	out := make([]searchResult, 0, limit)
	for _, block := range blocks[1:] {
		if len(out) >= limit {
			break
		}
		m := reResultLink.FindStringSubmatch(block)
		if m == nil {
			continue
		}
		link := html.UnescapeString(m[1])
		if link == "" || strings.HasPrefix(link, "javascript:") {
			continue
		}
		title := cleanHTML(m[2])
		if title == "" {
			continue
		}
		snippet := ""
		if sm := reSnippet.FindStringSubmatch(block); sm != nil {
			snippet = cleanHTML(sm[1])
		}
		out = append(out, searchResult{Title: title, URL: link, Snippet: clipText(snippet, 220)})
	}
	return out
}

func cleanHTML(s string) string {
	s = reTags.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	return strings.Join(strings.Fields(s), " ")
}
