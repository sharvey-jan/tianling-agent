// 轻量词法重排（rerank）：在粗排候选上做查询词覆盖率与命中密度打分，
// 与原检索分归一化加权合并后重排序。无第三方依赖，纯本地计算。
package rag

import "sort"

const (
	// rerankCandidates 粗排候选池下限（取 topK*3 与该值的较大者，不足时取全部）。
	rerankCandidates = 12
	// rerankWOrig / rerankWLex 最终分中「原分数归一化」与「词法分」的权重。
	rerankWOrig = 0.6
	rerankWLex  = 0.4
	// 词法分内部：查询词覆盖率与命中密度的权重。
	rerankWCover   = 0.7
	rerankWDensity = 0.3
)

// Rerank 对粗排候选做词法重排，返回前 topK 条（Score 被更新为重排合成分）。
// 词法分 = 0.7*查询词覆盖率 + 0.3*命中密度（相对候选最大密度归一化），
// 最终分 = 0.6*原分数归一化 + 0.4*词法分。
// query 为空 / hits 为空时按原顺序截断返回，不 panic。
func Rerank(query string, hits []Hit, topK int) []Hit {
	if topK <= 0 {
		return nil
	}
	if len(hits) == 0 {
		return nil
	}
	qtoks := dedupTokens(tokenize(query))
	if len(qtoks) == 0 {
		return truncateHits(hits, topK)
	}

	// 原分数归一化基准
	maxScore := 0.0
	for _, h := range hits {
		if h.Score > maxScore {
			maxScore = h.Score
		}
	}

	// 逐条统计词法特征
	covers := make([]float64, len(hits))
	densities := make([]float64, len(hits))
	maxDensity := 0.0
	for i, h := range hits {
		toks := tokenize(h.Chunk.Text)
		if len(toks) == 0 {
			continue
		}
		tf := make(map[string]int, len(toks))
		for _, t := range toks {
			tf[t]++
		}
		matchedTerms, matchedCount := 0, 0
		for _, q := range qtoks {
			if c := tf[q]; c > 0 {
				matchedTerms++
				matchedCount += c
			}
		}
		covers[i] = float64(matchedTerms) / float64(len(qtoks))
		densities[i] = float64(matchedCount) / float64(len(toks))
		if densities[i] > maxDensity {
			maxDensity = densities[i]
		}
	}

	type reranked struct {
		hit   Hit
		final float64
	}
	out := make([]reranked, 0, len(hits))
	for i, h := range hits {
		norm := 0.0
		if maxScore > 0 {
			norm = h.Score / maxScore
		}
		den := 0.0
		if maxDensity > 0 {
			den = densities[i] / maxDensity
		}
		lex := rerankWCover*covers[i] + rerankWDensity*den
		out = append(out, reranked{hit: h, final: rerankWOrig*norm + rerankWLex*lex})
	}
	// 降序；final 相同时保持原顺序（稳定语义，避免同分抖动）
	sort.SliceStable(out, func(a, b int) bool { return out[a].final > out[b].final })
	if len(out) > topK {
		out = out[:topK]
	}
	res := make([]Hit, 0, len(out))
	for _, r := range out {
		r.hit.Score = r.final
		res = append(res, r.hit)
	}
	return res
}

func dedupTokens(toks []string) []string {
	seen := make(map[string]struct{}, len(toks))
	out := toks[:0]
	for _, t := range toks {
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	return out
}

func truncateHits(hits []Hit, topK int) []Hit {
	if len(hits) > topK {
		return hits[:topK]
	}
	return hits
}

// rerankCandidatesFor 粗排候选数量：topK*3 与下限的较大者。
func rerankCandidatesFor(topK int) int {
	return max(topK*3, rerankCandidates)
}
