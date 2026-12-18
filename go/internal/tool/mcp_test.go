//go:build !js
// +build !js

package tool

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

// TestParseToolContentText：纯文本内容按顺序拼接，不产生图片。
func TestParseToolContentText(t *testing.T) {
	raw := json.RawMessage(`{"content":[{"type":"text","text":"第一段"},{"type":"text","text":"第二段"}]}`)
	text, imgs, isErr, err := parseToolContent(raw)
	if err != nil || isErr || len(imgs) != 0 {
		t.Fatalf("解析失败：err=%v isErr=%v imgs=%v", err, isErr, imgs)
	}
	if text != "第一段\n第二段" {
		t.Fatalf("文本应按顺序拼接，got %q", text)
	}
}

// TestParseToolContentImages：图片内容转成 dataURL，缺省 mime 按 image/png 处理。
func TestParseToolContentImages(t *testing.T) {
	raw := json.RawMessage(`{"content":[{"type":"text","text":"截图已保存"},{"type":"image","mimeType":"image/png","data":"AAAA"},{"type":"image","data":"BBBB"}]}`)
	text, imgs, _, err := parseToolContent(raw)
	if err != nil {
		t.Fatalf("解析失败：%v", err)
	}
	if text != "截图已保存" {
		t.Fatalf("文本应保留，got %q", text)
	}
	if len(imgs) != 2 || imgs[0] != "data:image/png;base64,AAAA" || imgs[1] != "data:image/png;base64,BBBB" {
		t.Fatalf("图片应转成 dataURL，got %v", imgs)
	}
}

// TestParseToolContentLimits：数量、体积与非图片类型都受控，超限给出文字说明。
func TestParseToolContentLimits(t *testing.T) {
	var sb strings.Builder
	sb.WriteString(`{"content":[`)
	for i := 0; i < maxMCPImages+1; i++ {
		if i > 0 {
			sb.WriteString(",")
		}
		fmt.Fprintf(&sb, `{"type":"image","mimeType":"image/png","data":"IMG%d"}`, i)
	}
	sb.WriteString(`,{"type":"image","mimeType":"application/pdf","data":"PDF"}`)
	fmt.Fprintf(&sb, `,{"type":"image","mimeType":"image/png","data":"%s"}`, strings.Repeat("A", maxMCPImageSize+1))
	sb.WriteString(`]}`)
	text, imgs, _, err := parseToolContent(json.RawMessage(sb.String()))
	if err != nil {
		t.Fatalf("解析失败：%v", err)
	}
	if len(imgs) != maxMCPImages {
		t.Fatalf("最多保留 %d 张图片，got %d", maxMCPImages, len(imgs))
	}
	if imgs[0] != "data:image/png;base64,IMG0" {
		t.Fatalf("应保留最早的 %d 张，got %s", maxMCPImages, imgs[0])
	}
	if !strings.Contains(text, "未回传") {
		t.Fatalf("超限图片应给出文字说明，got %q", text)
	}
	for _, img := range imgs {
		if strings.Contains(img, "PDF") {
			t.Fatal("非图片类型不应回传")
		}
	}
}

// TestParseToolContentError：错误标志与非法 JSON。
func TestParseToolContentError(t *testing.T) {
	_, imgs, isErr, err := parseToolContent(json.RawMessage(`{"content":[{"type":"text","text":"失败了"}],"isError":true}`))
	if err != nil || !isErr || len(imgs) != 0 {
		t.Fatalf("应识别错误标志：err=%v isErr=%v imgs=%v", err, isErr, imgs)
	}
	if _, _, _, err := parseToolContent(json.RawMessage(`not json`)); err == nil {
		t.Fatal("非法 JSON 应返回错误")
	}
}
