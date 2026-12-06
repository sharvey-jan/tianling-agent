package rag

import "testing"

func mkHit(text string, score float64) Hit {
	return Hit{Chunk: Chunk{ID: "c", DocID: "d", Seq: 0, Text: text}, Score: score, Doc: "文档"}
}

// 与 query 词汇高度重合的候选，即使原分数较低也应被重排到前面。
func TestRerankLexicalBoost(t *testing.T) {
	hits := []Hit{
		mkHit("今天天气晴朗，适合户外运动和郊游出行。", 0.9),
		mkHit("知识库检索引擎支持混合打分，知识库检索结果按相关度排序。", 0.6),
	}
	out := Rerank("知识库检索", hits, 2)
	if len(out) != 2 {
		t.Fatalf("期望返回 2 条，实际 %d", len(out))
	}
	if got := out[0].Chunk.Text; got != hits[1].Chunk.Text {
		t.Fatalf("高词汇重合的候选应排名第一，实际第一条=%q", got)
	}
	if out[0].Score <= out[1].Score {
		t.Fatalf("重排后第一条分数应高于第二条: %v vs %v", out[0].Score, out[1].Score)
	}
}

func TestRerankTopK(t *testing.T) {
	hits := []Hit{
		mkHit("知识库检索的第一种实现", 0.9),
		mkHit("知识库检索的第二种实现", 0.8),
		mkHit("知识库检索的第三种实现", 0.7),
		mkHit("与查询无关的内容", 0.6),
		mkHit("知识相关的另一段文本", 0.5),
	}
	out := Rerank("知识库检索", hits, 2)
	if len(out) != 2 {
		t.Fatalf("topK=2 应截断为 2 条，实际 %d", len(out))
	}
	for i := 1; i < len(out); i++ {
		if out[i].Score > out[i-1].Score {
			t.Fatalf("结果应按分数降序: [%d]=%v > [%d]=%v", i, out[i].Score, i-1, out[i-1].Score)
		}
	}
	out = Rerank("知识库检索", hits, 10)
	if len(out) != 5 {
		t.Fatalf("topK 大于候选数应返回全部 5 条，实际 %d", len(out))
	}
}

func TestRerankEmpty(t *testing.T) {
	if out := Rerank("知识库检索", nil, 4); out != nil {
		t.Fatalf("空 hits 应返回 nil，实际 %v", out)
	}
	if out := Rerank("", []Hit{mkHit("任意文本", 1)}, 4); len(out) != 1 || out[0].Score != 1 {
		t.Fatalf("空 query 应按原顺序截断返回: %+v", out)
	}
	if out := Rerank("   ", []Hit{mkHit("任意文本", 1), mkHit("另一条", 0.5)}, 1); len(out) != 1 || out[0].Score != 1 {
		t.Fatalf("纯空白 query 应按原顺序截断返回: %+v", out)
	}
	if out := Rerank("知识库检索", []Hit{mkHit("文本", 1)}, 0); out != nil {
		t.Fatalf("topK=0 应返回 nil，实际 %v", out)
	}
}

// Search 集成路径：粗排候选池 + 重排后最相关文档应排在首位，且遵守 topK。
func TestSearchRerankIntegration(t *testing.T) {
	ix := NewIndex()
	if _, err := ix.AddDoc("检索说明", "知识库检索支持 BM25 关键词与向量余弦的混合打分。知识库检索在浏览器本地完成，检索结果按相关度排序。", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := ix.AddDoc("天气日记", "今日天气晴朗，适合户外运动与郊游出行。", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := ix.AddDoc("会议纪要", "本周同步了项目进度，下周进行排期评审。", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := ix.AddDoc("检索FAQ", "如何优化知识库检索质量？知识库检索的分块与重叠策略影响召回效果。", nil); err != nil {
		t.Fatal(err)
	}

	hits := ix.Search("知识库检索", 2, nil)
	if len(hits) == 0 || len(hits) > 2 {
		t.Fatalf("应返回 1~2 条，实际 %d", len(hits))
	}
	if hits[0].Doc != "检索说明" && hits[0].Doc != "检索FAQ" {
		t.Fatalf("最相关文档应排在首位，实际 %q", hits[0].Doc)
	}
	for i := 1; i < len(hits); i++ {
		if hits[i].Score > hits[i-1].Score {
			t.Fatalf("Search 结果应按分数降序: [%d]=%v > [%d]=%v", i, hits[i].Score, i-1, hits[i-1].Score)
		}
	}
}
