//go:build js
// +build js

package store

import (
	"errors"
	"syscall/js"
)

// jshttpAwait 等待 JS Promise（避免与 jshttp 包相互依赖的重复实现）。
func jshttpAwait(p js.Value) (js.Value, error) {
	type result struct {
		v   js.Value
		err error
	}
	ch := make(chan result, 1)
	then := js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		ch <- result{v: args[0]}
		return js.Undefined()
	})
	defer then.Release()
	catch := js.FuncOf(func(this js.Value, args []js.Value) interface{} {
		ch <- result{err: errors.New(estr(args[0]))}
		return js.Undefined()
	})
	defer catch.Release()
	p.Call("then", then, catch)
	r := <-ch
	return r.v, r.err
}

func estr(v js.Value) string {
	if v.IsUndefined() || v.IsNull() {
		return "unknown error"
	}
	if m := v.Get("message"); !m.IsUndefined() {
		return m.String()
	}
	return v.String()
}
