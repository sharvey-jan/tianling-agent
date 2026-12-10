package doceng

import (
	"archive/zip"
	"bytes"
	"strings"
	"testing"
)

func zipOf(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestExtractXlsx(t *testing.T) {
	data := zipOf(t, map[string]string{
		"xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="销售数据" sheetId="1" r:id="rId1"/></sheets></workbook>`,
		"xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
		"xl/sharedStrings.xml": `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<si><t>产品</t></si><si><t>数量</t></si></sst>`,
		"xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>苹果</t></is></c><c r="B2"><v>42</v></c></row>
</sheetData></worksheet>`,
	})

	got, err := Extract("报表.xlsx", data)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"【销售数据】", "产品\t数量", "苹果\t42"} {
		if !strings.Contains(got, want) {
			t.Fatalf("应包含 %q，got %q", want, got)
		}
	}
}

func TestExtractPptx(t *testing.T) {
	data := zipOf(t, map[string]string{
		"ppt/slides/slide1.xml": `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<a:p><a:r><a:t>第一页标题</a:t></a:r></a:p></p:sld>`,
		"ppt/slides/slide2.xml": `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<a:p><a:r><a:t>第二页标题</a:t></a:r></a:p></p:sld>`,
	})

	got, err := Extract("演示.pptx", data)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got, "【第 1 页】\n第一页标题") || !strings.Contains(got, "【第 2 页】\n第二页标题") {
		t.Fatalf("幻灯片文本或顺序不正确，got %q", got)
	}
}

func TestExtractUnsupported(t *testing.T) {
	if _, err := Extract("旧格式.xls", []byte("not a zip")); err == nil {
		t.Fatal("不支持的格式应返回错误")
	}
}

// utf16LE 把 rune 序列编码为 UTF-16LE 字节（测试用，覆盖 BMP 字符足够）。
func utf16LE(s string) []byte {
	var out []byte
	for _, r := range s {
		out = append(out, byte(r), byte(r>>8))
	}
	return out
}

func TestExtractLegacyDoc(t *testing.T) {
	// 模拟 .doc：噪声字节 + UTF-16LE 中文正文 + ASCII 段
	var data []byte
	data = append(data, 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1) // OLE2 魔数
	data = append(data, 0x01, 0x00, 0xFF, 0x07, 0x00, 0x00)
	data = append(data, utf16LE("项目季度总结报告：本季度营收增长百分之二十。")...)
	data = append(data, 0x00, 0x00, 0x00, 0x00, 0x05, 0x00, 0x00, 0x00) // 保持偶对齐
	data = append(data, []byte("Revenue: 1,240,000 USD (FY26 Q3)")...)
	data = append(data, 0x0D, 0x0A, 0x00, 0x00) // 保持偶对齐
	data = append(data, utf16LE("结论：整体向好。")...)
	got, err := Extract("旧文档.doc", data)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"项目季度总结报告", "营收增长", "Revenue: 1,240,000", "结论：整体向好"} {
		if !strings.Contains(got, want) {
			t.Fatalf("应包含 %q，实际：%q", want, got)
		}
	}
}

func TestExtractLegacyEmpty(t *testing.T) {
	if _, err := Extract("空.ppt", []byte("\xD0\xCF\x11\xE0\x00\x01\x02\x03")); err == nil {
		t.Fatal("无可读文本时应返回错误")
	}
	if _, err := Extract("小.doc", []byte("ab")); err == nil {
		t.Fatal("内容过小应返回错误")
	}
}
