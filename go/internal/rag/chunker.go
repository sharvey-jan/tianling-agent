// Package rag 浏览器内本地检索引擎：
// 文本分块、BM25 关键词检索、向量（可选）混合检索与本地持久化。
package rag

import (
	"strings"
	"unicode"
)

// Chunk 文档分块。
type Chunk struct {
	ID    string `json:"id"`
	DocID string `json:"docId"`
	Seq   int    `json:"seq"`
	Text  string `json:"text"`
}

// ChunkText 将文本按段落聚合为带重叠的分块。
// maxLen / overlap 以 rune 计，maxLen<=0 时使用默认 500/60。
func ChunkText(text, docID string, maxLen, overlap int) []Chunk {
	if maxLen <= 0 {
		maxLen = 500
	}
	if overlap <= 0 {
		overlap = 60
	}
	paras := splitParagraphs(text)
	var chunks []Chunk
	var cur strings.Builder
	flush := func() {
		t := strings.TrimSpace(cur.String())
		if t != "" {
			chunks = append(chunks, Chunk{Text: t})
		}
		cur.Reset()
	}
	for _, p := range paras {
		runes := []rune(p)
		// 超长段落硬切
		for len(runes) > maxLen {
			if cur.Len() > 0 {
				flush()
			}
			chunks = append(chunks, Chunk{Text: string(runes[:maxLen])})
			runes = runes[maxLen-overlap:]
		}
		if cur.Len()+len(runes)+1 > maxLen {
			flush()
			// 携带上块尾部做重叠
			if tail := tailOf(chunks, overlap); tail != "" {
				cur.WriteString(tail)
			}
		}
		if cur.Len() > 0 {
			cur.WriteString("\n")
		}
		cur.WriteString(string(runes))
	}
	flush()

	for i := range chunks {
		chunks[i].DocID = docID
		chunks[i].Seq = i
	}
	return chunks
}

func tailOf(chunks []Chunk, n int) string {
	if len(chunks) == 0 {
		return ""
	}
	r := []rune(chunks[len(chunks)-1].Text)
	if len(r) <= n {
		return chunks[len(chunks)-1].Text
	}
	return string(r[len(r)-n:])
}

func splitParagraphs(text string) []string {
	fields := strings.FieldsFunc(text, func(r rune) bool {
		return r == '\n' || r == '\r'
	})
	// 保留空行分隔的段落结构：简化为按行聚合
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	var paras []string
	var buf strings.Builder
	for _, ln := range lines {
		if strings.TrimSpace(ln) == "" {
			if buf.Len() > 0 {
				paras = append(paras, buf.String())
				buf.Reset()
			}
			continue
		}
		if buf.Len() > 0 {
			buf.WriteString("\n")
		}
		buf.WriteString(ln)
	}
	if buf.Len() > 0 {
		paras = append(paras, buf.String())
	}
	if len(paras) == 0 && len(fields) > 0 {
		return fields
	}
	return paras
}

// tokenize 混合分词：拉丁词元 + CJK 双字组（bigram），小写化。
func tokenize(s string) []string {
	s = strings.ToLower(s)
	var toks []string
	var latin strings.Builder
	var cjk []rune
	flushLatin := func() {
		if latin.Len() > 0 {
			toks = append(toks, latin.String())
			latin.Reset()
		}
	}
	flushCJK := func() {
		switch len(cjk) {
		case 0:
		case 1:
			toks = append(toks, string(cjk))
		default:
			for i := 0; i < len(cjk)-1; i++ {
				toks = append(toks, string(cjk[i:i+2]))
			}
		}
		cjk = cjk[:0]
	}
	for _, r := range s {
		switch {
		case unicode.Is(unicode.Han, r) || unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) || unicode.Is(unicode.Hangul, r):
			flushLatin()
			cjk = append(cjk, r)
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			flushCJK()
			latin.WriteRune(r)
		default:
			flushLatin()
			flushCJK()
		}
	}
	flushLatin()
	flushCJK()
	return toks
}
