package rag

import (
	"fmt"
	"math"
	"strings"
	"sync"

	"tianling/agent/internal/llm"
)

// Embedder 向量生成器。
type Embedder interface {
	// Dim 向量维度；0 表示未知（哈希回退除外）。
	Dim() int
	// EmbedTexts 批量生成向量。
	EmbedTexts(texts []string) ([][]float32, error)
	// Name 名称。
	Name() string
}

// OllamaEmbedder 基于 Ollama /api/embeddings 的本地向量生成器。
type OllamaEmbedder struct {
	client *llm.Client
	model  string
}

// NewOllamaEmbedder 创建本地向量生成器。
func NewOllamaEmbedder(c *llm.Client, model string) *OllamaEmbedder {
	return &OllamaEmbedder{client: c, model: model}
}

func (e *OllamaEmbedder) Dim() int     { return 0 }
func (e *OllamaEmbedder) Name() string { return "ollama:" + e.model }

func (e *OllamaEmbedder) EmbedTexts(texts []string) ([][]float32, error) {
	if strings.TrimSpace(e.model) == "" {
		return nil, fmt.Errorf("未配置向量化模型")
	}
	out := make([][]float32, len(texts))
	var firstErr error
	for i, t := range texts {
		v, err := e.client.Embed(e.model, truncateForEmbed(t))
		if err != nil {
			if firstErr == nil {
				firstErr = fmt.Errorf("向量化失败: %w", err)
			}
			continue
		}
		out[i] = v
	}
	if firstErr != nil {
		return nil, firstErr
	}
	return out, nil
}

// HashEmbedder 免模型的回退向量：字符 bigram 哈希到固定维度，L2 归一化。
// 保证在本地未部署向量模型时混合检索仍可用的确定性降级方案。
type HashEmbedder struct {
	dim int
}

// NewHashEmbedder 创建哈希回退向量生成器。
func NewHashEmbedder() *HashEmbedder { return &HashEmbedder{dim: 256} }

func (e *HashEmbedder) Dim() int     { return e.dim }
func (e *HashEmbedder) Name() string { return "hash-fallback" }

func (e *HashEmbedder) EmbedTexts(texts []string) ([][]float32, error) {
	out := make([][]float32, len(texts))
	for i, t := range texts {
		v := make([]float32, e.dim)
		for _, tok := range tokenize(t) {
			h := fnv32(tok)
			// 先取模再转 int：WASM 下 int 为 32 位，直接 int(h) 可能溢出为负数
			v[int(h%uint32(e.dim))] += 1
		}
		var norm float32
		for _, x := range v {
			norm += x * x
		}
		if norm > 0 {
			norm = float32(math.Sqrt(float64(norm)))
			for j := range v {
				v[j] /= norm
			}
		}
		out[i] = v
	}
	return out, nil
}

// BatchEmbedBatch 带并发上限与进度回调的批量向量化。
func BatchEmbed(emb Embedder, texts []string, onProgress func(done, total int)) ([][]float32, error) {
	const workers = 4
	vecs := make([][]float32, len(texts))
	done := make([]bool, len(texts))
	var mu sync.Mutex
	var firstErr error
	sem := make(chan struct{}, workers)
	var wg sync.WaitGroup
	for i := range texts {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			vs, err := emb.EmbedTexts([]string{texts[i]})
			mu.Lock()
			defer mu.Unlock()
			if err != nil && firstErr == nil {
				firstErr = err
			}
			if err == nil && len(vs) == 1 {
				vecs[i] = vs[0]
				done[i] = true
			}
			if onProgress != nil {
				cnt := 0
				for _, d := range done {
					if d {
						cnt++
					}
				}
				onProgress(cnt, len(texts))
			}
		}(i)
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	return vecs, nil
}

func truncateForEmbed(s string) string {
	r := []rune(s)
	if len(r) > 2000 {
		return string(r[:2000])
	}
	return s
}

func fnv32(s string) uint32 {
	var h uint32 = 2166136261
	for i := 0; i < len(s); i++ {
		h ^= uint32(s[i])
		h *= 16777619
	}
	return h
}
