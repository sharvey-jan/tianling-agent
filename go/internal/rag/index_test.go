package rag

import (
	"strings"
	"testing"
)

func TestAddDocRejectsOversized(t *testing.T) {
	ix := NewIndex()
	big := strings.Repeat("字", maxDocChars+1)
	if _, err := ix.AddDoc("big.txt", big, nil); err == nil {
		t.Fatal("超过字符上限的文档应被拒绝")
	}
}

func TestSearchWithHashEmbedder(t *testing.T) {
	ix := NewIndex()
	emb := NewHashEmbedder()
	if _, err := ix.AddDoc("水果.txt", "苹果 香蕉 水果", emb); err != nil {
		t.Fatal(err)
	}
	if _, err := ix.AddDoc("汽车.txt", "汽车 轮胎 发动机", emb); err != nil {
		t.Fatal(err)
	}
	hits := ix.Search("苹果", 3, emb)
	if len(hits) == 0 || hits[0].Doc != "水果.txt" {
		t.Fatalf("混合检索应优先命中水果文档，got %+v", hits)
	}
}
