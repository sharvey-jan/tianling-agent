//go:build js
// +build js

package store

import (
	"fmt"
	"syscall/js"
)

// JSStorage 基于 window.__tlStorage 的实现（前端 IndexedDB）。
type JSStorage struct{}

// NewJSStorage 创建 JS 存储驱动。
func NewJSStorage() *JSStorage { return &JSStorage{} }

func storageObj() js.Value {
	return js.Global().Get("window").Get("__tlStorage")
}

// Get 读取键值。
func (s *JSStorage) Get(key string) ([]byte, error) {
	o := storageObj()
	if o.IsUndefined() {
		return nil, fmt.Errorf("store: 前端存储未初始化")
	}
	v, err := jshttpAwait(o.Call("get", key))
	if err != nil {
		return nil, err
	}
	if v.IsNull() || v.IsUndefined() {
		return nil, ErrNotFound
	}
	n := v.Length()
	out := make([]byte, n)
	js.CopyBytesToGo(out, v)
	return out, nil
}

// Set 写入键值。
func (s *JSStorage) Set(key string, val []byte) error {
	o := storageObj()
	if o.IsUndefined() {
		return fmt.Errorf("store: 前端存储未初始化")
	}
	u8 := js.Global().Get("Uint8Array").New(len(val))
	js.CopyBytesToJS(u8, val)
	_, err := jshttpAwait(o.Call("set", key, u8))
	return err
}

// Del 删除键。
func (s *JSStorage) Del(key string) error {
	o := storageObj()
	if o.IsUndefined() {
		return fmt.Errorf("store: 前端存储未初始化")
	}
	_, err := jshttpAwait(o.Call("del", key))
	return err
}
