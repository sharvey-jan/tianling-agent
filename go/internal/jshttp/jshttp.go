// Package jshttp 封装浏览器 fetch 的 JSON 请求与 SSE 流式读取，
// 供 llm / rag 包在 js/wasm 环境中发起 HTTP 调用。
//go:build js
// +build js

package jshttp

import (
	"errors"
	"fmt"
	"syscall/js"
	"time"
)

// Await 等待一个 JS Promise 完成并返回其结果值。
func Await(p js.Value) (js.Value, error) {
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
		ch <- result{err: errors.New(errString(args[0]))}
		return js.Undefined()
	})
	defer catch.Release()
	p.Call("then", then, catch)
	r := <-ch
	return r.v, r.err
}

func errString(v js.Value) string {
	if v.IsUndefined() || v.IsNull() {
		return "unknown error"
	}
	if m := v.Get("message"); !m.IsUndefined() {
		return m.String()
	}
	return v.String()
}

// PostJSON 发送 POST 请求并读取完整响应体。
func PostJSON(url string, headers map[string]string, body []byte) ([]byte, error) {
	opts := js.Global().Get("Object").New()
	opts.Set("method", "POST")
	h := js.Global().Get("Object").New()
	for k, v := range headers {
		h.Set(k, v)
	}
	opts.Set("headers", h)
	opts.Set("body", string(body))

	resp, err := Await(js.Global().Call("fetch", url, opts))
	if err != nil {
		return nil, fmt.Errorf("网络请求失败: %w", err)
	}
	status := resp.Get("status").Int()
	if status >= 400 {
		tb, _ := Await(resp.Call("text"))
		msg := ""
		if tb.Truthy() {
			msg = tb.String()
		}
		return nil, fmt.Errorf("HTTP %d: %s", status, truncate(msg, 300))
	}
	ab, err := Await(resp.Call("arrayBuffer"))
	if err != nil {
		return nil, err
	}
	u8 := js.Global().Get("Uint8Array").New(ab)
	out := make([]byte, u8.Length())
	js.CopyBytesToGo(out, u8)
	return out, nil
}

// GetText 发送 GET 请求并返回响应体文本（用于网页 / 搜索抓取）。
func GetText(url string, headers map[string]string) (string, error) {
	opts := js.Global().Get("Object").New()
	opts.Set("method", "GET")
	h := js.Global().Get("Object").New()
	for k, v := range headers {
		h.Set(k, v)
	}
	opts.Set("headers", h)
	resp, err := Await(js.Global().Call("fetch", url, opts))
	if err != nil {
		return "", fmt.Errorf("网络请求失败: %w", err)
	}
	status := resp.Get("status").Int()
	tb, _ := Await(resp.Call("text"))
	body := ""
	if tb.Truthy() {
		body = tb.String()
	}
	if status >= 400 {
		return "", fmt.Errorf("HTTP %d: %s", status, truncate(body, 300))
	}
	return body, nil
}

// RawResponse 原始 HTTP 响应（供 MCP 等需要读取响应头的场景）。
type RawResponse struct {
	Status  int
	Headers map[string]string
	Body    string
}

// Request 发送带 JSON 体的请求并返回状态码、响应头与文本响应体。
func Request(method, url string, headers map[string]string, body []byte) (*RawResponse, error) {
	opts := js.Global().Get("Object").New()
	opts.Set("method", method)
	h := js.Global().Get("Object").New()
	for k, v := range headers {
		h.Set(k, v)
	}
	opts.Set("headers", h)
	if len(body) > 0 {
		opts.Set("body", string(body))
	}
	resp, err := Await(js.Global().Call("fetch", url, opts))
	if err != nil {
		return nil, fmt.Errorf("网络请求失败: %w", err)
	}
	status := resp.Get("status").Int()
	out := map[string]string{}
	hdrs := resp.Get("headers")
	if hdrs.Truthy() {
		for _, k := range []string{"content-type", "mcp-session-id"} {
			if v := hdrs.Call("get", k); v.Truthy() {
				out[k] = v.String()
			}
		}
	}
	tb, _ := Await(resp.Call("text"))
	text := ""
	if tb.Truthy() {
		text = tb.String()
	}
	return &RawResponse{Status: status, Headers: out, Body: text}, nil
}

// ErrAborted 表示调用方主动中止了流式读取。
var ErrAborted = errors.New("请求已中止")

// activeControllers 记录进行中的流式请求 AbortController：停止信号需要真正
// abort 掉悬挂在 reader.read() 上的 fetch——仅靠 Go 侧轮询停止标志无法打断
// 一个永远不返回数据的读操作（服务端悬挂/限流时会出现）。
var activeControllers []*js.Value

// AbortAll 中止当前所有进行中的流式请求（挂起的 reader.read() 会立即以错误结束）。
func AbortAll() {
	for _, ac := range activeControllers {
		ac.Call("abort")
	}
	activeControllers = nil
}

// FetchStream 以 SSE 方式流式读取响应体，每收到一段数据回调一次 onChunk。
// shouldStop 返回 true 时中止读取并返回 ErrAborted。
func FetchStream(url string, headers map[string]string, body []byte, onChunk func([]byte), shouldStop func() bool) error {
	opts := js.Global().Get("Object").New()
	opts.Set("method", "POST")
	h := js.Global().Get("Object").New()
	for k, v := range headers {
		h.Set(k, v)
	}
	opts.Set("headers", h)
	opts.Set("body", string(body))
	// AbortController：让外部停止信号（window.tianling.stop → AbortAll）能真正
	// 掐断 fetch，而不是等一个永远不返回数据的 read()
	ac := js.Global().Get("AbortController").New()
	opts.Set("signal", ac.Get("signal"))
	activeControllers = append(activeControllers, &ac)
	defer func() {
		for i, c := range activeControllers {
			if c == &ac {
				activeControllers = append(activeControllers[:i], activeControllers[i+1:]...)
				break
			}
		}
	}()

	resp, err := Await(js.Global().Call("fetch", url, opts))
	if err != nil {
		return fmt.Errorf("网络请求失败: %w", err)
	}
	status := resp.Get("status").Int()
	if status >= 400 {
		tb, _ := Await(resp.Call("text"))
		msg := ""
		if tb.Truthy() {
			msg = tb.String()
		}
		return fmt.Errorf("HTTP %d: %s", status, truncate(msg, 300))
	}
	reader := resp.Get("body").Call("getReader")
	dec := js.Global().Get("TextDecoder").New("utf-8")
	flag := js.Global().Get("Object").New()
	flag.Set("stream", true)
	// 空闲超时：服务端悬挂/网络抖动时 reader.read() 可能永远不返回数据，
	// 45 秒收不到任何数据就 abort 连接并报明确错误，避免前端无限等待。
	const idleTimeout = 45 * time.Second
	idleFired := false
	idleTimer := time.AfterFunc(idleTimeout, func() {
		idleFired = true
		ac.Call("abort")
	})
	defer idleTimer.Stop()
	for {
		if shouldStop != nil && shouldStop() {
			reader.Call("cancel")
			return ErrAborted
		}
		res, err := Await(reader.Call("read"))
		if err != nil {
			if idleFired {
				return fmt.Errorf("响应超时：%d 秒未收到数据（网络或服务端异常），请稍后重试", int(idleTimeout.Seconds()))
			}
			return err
		}
		if res.Get("done").Bool() {
			break
		}
		idleTimer.Reset(idleTimeout)
		chunk := dec.Call("decode", res.Get("value"), flag)
		if chunk.String() != "" {
			onChunk([]byte(chunk.String()))
		}
	}
	if idleFired {
		return fmt.Errorf("响应超时：%d 秒未收到数据（网络或服务端异常），请稍后重试", int(idleTimeout.Seconds()))
	}
	return nil
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "..."
}
