package rag

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"
)

// Doc 知识库中的文档元信息。
type Doc struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Chunks    int    `json:"chunks"`
	Chars     int    `json:"chars"`
	CreatedAt string `json:"createdAt"`
	Embedded  bool   `json:"embedded"`
}

// Hit 检索命中。
type Hit struct {
	Chunk Chunk   `json:"chunk"`
	Score float64 `json:"score"`
	Doc   string  `json:"doc"`
}

// Index 混合检索索引：BM25 关键词 + 余弦向量（向量缺失时自动退化为纯 BM25）。
type Index struct {
	mu      sync.Mutex
	docs    map[string]*Doc
	order   []string
	chunks  []Chunk
	vectors [][]float32
	// BM25 统计
	df   map[string]int
	tf   []map[string]int // 每块词频
	dlen []int
	avg  float64
}

// NewIndex 创建空索引。
func NewIndex() *Index {
	return &Index{docs: map[string]*Doc{}, df: map[string]int{}}
}

const (
	bm25K1 = 1.5
	bm25B  = 0.75
	// maxDocChars 单个文档入库的字符上限：超大文档会在 WASM 内存中占用过多空间。
	maxDocChars = 2_000_000
)

func newID() string {
	b := make([]byte, 8)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// AddDoc 加入文档并建立索引；embedder 可为 nil（纯 BM25）。
func (ix *Index) AddDoc(name, text string, emb Embedder) (*Doc, error) {
	chars := len([]rune(text))
	if chars > maxDocChars {
		return nil, fmt.Errorf("文档过长（%d 字符，上限 %d），请拆分后再导入", chars, maxDocChars)
	}
	id := newID()
	chs := ChunkText(text, id, 0, 0)
	if len(chs) == 0 {
		return nil, fmt.Errorf("文档内容为空，无法建立索引")
	}

	// 向量化在锁外执行（可能触发网络调用，耗时较长）
	var vecs [][]float32
	embedded := false
	if emb != nil {
		texts := chunkTexts(chs)
		v, err := BatchEmbed(emb, texts, nil)
		if err == nil {
			vecs = v
			embedded = true
		}
		// 向量化失败不阻断入库：仍保留 BM25 能力
	}

	ix.mu.Lock()
	defer ix.mu.Unlock()

	doc := &Doc{
		ID:        id,
		Name:      name,
		Chunks:    len(chs),
		Chars:     chars,
		CreatedAt: time.Now().Format(time.RFC3339),
		Embedded:  embedded,
	}

	ix.chunks = append(ix.chunks, chs...)
	for i := range chs {
		if embedded {
			ix.vectors = append(ix.vectors, vecs[i])
		} else {
			ix.vectors = append(ix.vectors, nil)
		}
		tf := map[string]int{}
		toks := tokenize(chs[i].Text)
		for _, t := range toks {
			tf[t]++
		}
		ix.tf = append(ix.tf, tf)
		ix.dlen = append(ix.dlen, len(toks))
		for t := range tf {
			ix.df[t]++
		}
	}

	ix.docs[id] = doc
	ix.order = append(ix.order, id)
	ix.recalcAvg()
	return doc, nil
}

func chunkTexts(chs []Chunk) []string {
	out := make([]string, len(chs))
	for i, c := range chs {
		out[i] = c.Text
	}
	return out
}

func (ix *Index) recalcAvg() {
	if len(ix.dlen) == 0 {
		ix.avg = 0
		return
	}
	sum := 0
	for _, d := range ix.dlen {
		sum += d
	}
	ix.avg = float64(sum) / float64(len(ix.dlen))
}

// RemoveDoc 删除文档及其全部数据。
func (ix *Index) RemoveDoc(docID string) error {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	if _, ok := ix.docs[docID]; !ok {
		return fmt.Errorf("文档不存在")
	}
	var (
		nChunks []Chunk
		nVec    [][]float32
		nTf     []map[string]int
		nDlen   []int
	)
	ix.df = map[string]int{}
	for i, c := range ix.chunks {
		if c.DocID == docID {
			continue
		}
		nChunks = append(nChunks, c)
		nVec = append(nVec, ix.vectors[i])
		tf := ix.tf[i]
		nTf = append(nTf, tf)
		nDlen = append(nDlen, ix.dlen[i])
		for t := range tf {
			ix.df[t]++
		}
	}
	ix.chunks, ix.vectors, ix.tf, ix.dlen = nChunks, nVec, nTf, nDlen
	delete(ix.docs, docID)
	var nOrder []string
	for _, id := range ix.order {
		if id != docID {
			nOrder = append(nOrder, id)
		}
	}
	ix.order = nOrder
	ix.recalcAvg()
	return nil
}

// Docs 文档列表（按加入顺序）。
func (ix *Index) Docs() []Doc {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	out := make([]Doc, 0, len(ix.order))
	for _, id := range ix.order {
		out = append(out, *ix.docs[id])
	}
	return out
}

// Stats 索引统计。
type Stats struct {
	Docs      int    `json:"docs"`
	Chunks    int    `json:"chunks"`
	Embedded  bool   `json:"embedded"`
	EmbedName string `json:"embedName"`
}

// Stats 返回统计信息。
func (ix *Index) Stats() Stats {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	st := Stats{Docs: len(ix.docs), Chunks: len(ix.chunks)}
	for _, v := range ix.vectors {
		if v != nil {
			st.Embedded = true
			break
		}
	}
	return st
}

// Search 混合检索 topK 命中。
func (ix *Index) Search(query string, topK int, emb Embedder) []Hit {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	if len(ix.chunks) == 0 || topK <= 0 {
		return nil
	}
	qtoks := tokenize(query)
	if len(qtoks) == 0 {
		return nil
	}
	n := len(ix.chunks)

	// BM25 打分
	scores := make([]float64, n)
	for _, t := range qtoks {
		dfn := float64(ix.df[t])
		if dfn == 0 {
			continue
		}
		idf := math.Log(1 + (float64(n)-dfn+0.5)/(dfn+0.5))
		for i, tfm := range ix.tf {
			f := float64(tfm[t])
			if f == 0 {
				continue
			}
			dl := float64(ix.dlen[i])
			norm := f * (bm25K1 + 1) / (f + bm25K1*(1-bm25B+bm25B*dl/maxF(ix.avg, 1)))
			scores[i] += idf * norm
		}
	}

	// 查询向量
	var qvec []float32
	if emb != nil {
		if vs, err := emb.EmbedTexts([]string{query}); err == nil && len(vs) == 1 {
			qvec = vs[0]
		}
	}

	hasVec := false
	if qvec != nil {
		for _, v := range ix.vectors {
			if v != nil {
				hasVec = true
				break
			}
		}
	}

	// BM25 归一化基准只算一次，避免在候选循环里反复扫描全部得分（O(N²)）
	maxBM25 := 0.0
	for _, s := range scores {
		if s > maxBM25 {
			maxBM25 = s
		}
	}

	hits := make([]Hit, 0, len(scores))
	for i, s := range scores {
		if s <= 0 && !hasVec {
			continue
		}
		final := s
		if hasVec && qvec != nil && ix.vectors[i] != nil {
			norm := 0.0
			if maxBM25 > 0 {
				norm = s / maxBM25
			}
			final = 0.5*norm + 0.5*float64(cosine(qvec, ix.vectors[i]))
		}
		if final <= 0 {
			continue
		}
		docName := ""
		if d, ok := ix.docs[ix.chunks[i].DocID]; ok {
			docName = d.Name
		}
		hits = append(hits, Hit{Chunk: ix.chunks[i], Score: final, Doc: docName})
	}
	sort.Slice(hits, func(a, b int) bool { return hits[a].Score > hits[b].Score })
	// 粗排候选池：topK*3（至少 12 个，不足时取全部），再做轻量词法重排
	if cand := rerankCandidatesFor(topK); len(hits) > cand {
		hits = hits[:cand]
	}
	return Rerank(query, hits, topK)
}

func maxF(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}

func cosine(a, b []float32) float32 {
	var dot, na, nb float64
	for i := range a {
		dot += float64(a[i]) * float64(b[i])
		na += float64(a[i]) * float64(a[i])
		nb += float64(b[i]) * float64(b[i])
	}
	if na == 0 || nb == 0 {
		return 0
	}
	return float32(dot / (math.Sqrt(na) * math.Sqrt(nb)))
}

// snapshot / restore —— 持久化

type indexSnapshot struct {
	Docs    []*Doc      `json:"docs"`
	Order   []string    `json:"order"`
	Chunks  []Chunk     `json:"chunks"`
	Vectors [][]float32 `json:"vectors"`
}

// EmbedAll 为所有缺失向量的分块补做向量化，返回补算数量。
func (ix *Index) EmbedAll(emb Embedder, onProgress func(done, total int)) (int, error) {
	type task struct {
		pos  int
		text string
	}
	ix.mu.Lock()
	var tasks []task
	for i, v := range ix.vectors {
		if v == nil {
			tasks = append(tasks, task{pos: i, text: ix.chunks[i].Text})
		}
	}
	ix.mu.Unlock()
	if len(tasks) == 0 {
		return 0, nil
	}

	done := 0
	for _, t := range tasks {
		vs, err := emb.EmbedTexts([]string{t.text})
		if err != nil {
			return 0, err
		}
		ix.mu.Lock()
		ix.vectors[t.pos] = vs[0]
		ix.mu.Unlock()
		done++
		if onProgress != nil {
			onProgress(done, len(tasks))
		}
	}
	return len(tasks), nil
}

// Marshal 序列化整个索引。
func (ix *Index) Marshal() ([]byte, error) {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	snap := indexSnapshot{Order: ix.order, Chunks: ix.chunks, Vectors: ix.vectors}
	for _, id := range ix.order {
		snap.Docs = append(snap.Docs, ix.docs[id])
	}
	return json.Marshal(snap)
}

// Restore 从快照恢复索引并重建 BM25 统计。
func (ix *Index) Restore(data []byte) error {
	var snap indexSnapshot
	if err := json.Unmarshal(data, &snap); err != nil {
		return err
	}
	ix.mu.Lock()
	defer ix.mu.Unlock()
	ix.docs = map[string]*Doc{}
	ix.order = snap.Order
	ix.chunks = snap.Chunks
	ix.vectors = snap.Vectors
	ix.df = map[string]int{}
	ix.tf = nil
	ix.dlen = nil
	for _, d := range snap.Docs {
		ix.docs[d.ID] = d
	}
	for _, c := range ix.chunks {
		tf := map[string]int{}
		toks := tokenize(c.Text)
		for _, t := range toks {
			tf[t]++
		}
		ix.tf = append(ix.tf, tf)
		ix.dlen = append(ix.dlen, len(toks))
		for t := range tf {
			ix.df[t]++
		}
	}
	ix.recalcAvg()
	return nil
}
