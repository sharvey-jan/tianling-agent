//go:build !js
// +build !js

// 原生（非 js/wasm）构建的占位实现：仅供本地 go test 编译与纯逻辑单测使用，
// 运行时网络能力仅存在于 js/wasm 环境。
package jshttp

import "errors"

var errNative = errors.New("jshttp 仅支持 js/wasm 环境")

// RawResponse 原生构建下的占位响应。
type RawResponse struct {
	Status  int
	Headers map[string]string
	Body    string
}

// Await 占位。
func Await(_ any) (struct{}, error) { return struct{}{}, errNative }

// PostJSON 占位。
func PostJSON(_ string, _ map[string]string, _ []byte) ([]byte, error) { return nil, errNative }

// GetText 占位。
func GetText(_ string, _ map[string]string) (string, error) { return "", errNative }

// Request 占位。
func Request(_, _ string, _ map[string]string, _ []byte) (*RawResponse, error) {
	return nil, errNative
}

// FetchStream 占位。
func FetchStream(_ string, _ map[string]string, _ []byte, _ func([]byte), _ func() bool) error {
	return errNative
}
