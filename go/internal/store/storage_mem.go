//go:build !js
// +build !js

package store

import "sync"

// MemoryStorage 原生构建下的内存实现，供本地单测使用。
type MemoryStorage struct {
	mu   sync.RWMutex
	data map[string][]byte
}

// NewMemoryStorage 创建内存存储驱动。
func NewMemoryStorage() *MemoryStorage { return &MemoryStorage{data: map[string][]byte{}} }

// Get 读取键值。
func (m *MemoryStorage) Get(key string) ([]byte, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	v, ok := m.data[key]
	if !ok {
		return nil, ErrNotFound
	}
	out := make([]byte, len(v))
	copy(out, v)
	return out, nil
}

// Set 写入键值。
func (m *MemoryStorage) Set(key string, val []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := make([]byte, len(val))
	copy(cp, val)
	m.data[key] = cp
	return nil
}

// Del 删除键。
func (m *MemoryStorage) Del(key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.data, key)
	return nil
}
