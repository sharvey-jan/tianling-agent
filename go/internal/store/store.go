// Package store 提供浏览器端持久化抽象。
// js/wasm 环境下由前端注册的 window.__tlStorage（IndexedDB 封装）承载，
// 键值均为字节切片，由上层负责序列化。
// 原生构建（本地单测）提供内存实现 storage_mem.go。
package store

import "errors"

// Storage 持久化接口。
type Storage interface {
	Get(key string) ([]byte, error)
	Set(key string, val []byte) error
	Del(key string) error
}

// ErrNotFound 键不存在。
var ErrNotFound = errors.New("store: key not found")
